// Official contract: https://docs.melhorenvio.com.br/reference/calculo-de-fretes-por-produtos
// Environment separation: https://docs.melhorenvio.com.br/reference/introducao-api-melhor-envio
import { site } from './store-config.mjs';
const urls = Object.freeze({
  sandbox: 'https://sandbox.melhorenvio.com.br/api/v2/me/shipment/calculate',
  production: 'https://melhorenvio.com.br/api/v2/me/shipment/calculate',
});
const variantPattern = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const cepPattern = /^\d{5}-?\d{3}$/;
const limit = (n, min, max) => Number.isSafeInteger(n) && n >= min && n <= max;
const record = x => x !== null && typeof x === 'object' && !Array.isArray(x);
const MAX_RESPONSE_BYTES=512*1024;
const error = () => new Error('Cotação de frete indisponível.');

function postal(value) {
  if (typeof value !== 'string' || !cepPattern.test(value)) throw error();
  const cep=value.replace('-','');
  if (cep==='00000000') throw error();
  return cep;
}

function quantities(items) {
  if (!Array.isArray(items) || !limit(items.length,1,25)) throw error();
  const byVariant=new Map();
  let total=0;
  for(const item of items){
    if(!record(item)||typeof item.variantId!=='string'||!variantPattern.test(item.variantId)||
       !limit(item.quantity,1,99)) throw error();
    const id=item.variantId.toLowerCase();
    byVariant.set(id,(byVariant.get(id)??0)+item.quantity);
    total+=item.quantity;
    if(total>99) throw error();
  }
  return byVariant;
}

function productPackets(byVariant, packages) {
  if(!(packages instanceof Map)) throw error();
  let grams=0, insured=0;
  return [...byVariant].map(([id,quantity],index)=>{
    const spec=packages.get(id);
    if(!record(spec)||!limit(spec.widthMm,10,2000)||!limit(spec.heightMm,10,2000)||
       !limit(spec.lengthMm,10,2000)||!limit(spec.weightGrams,1,50000)||
       !limit(spec.insuredValueCents,1,10_000_000)) throw error();
    grams+=spec.weightGrams*quantity;
    insured+=spec.insuredValueCents*quantity;
    if(grams>200_000||insured>100_000_000) throw error();
    return {id:'item-'+(index+1),width:spec.widthMm/10,height:spec.heightMm/10,length:spec.lengthMm/10,
      weight:spec.weightGrams/1000,insurance_value:spec.insuredValueCents/100,quantity};
  });
}

async function limitedJson(response) {
  if(!response.ok||response.redirected||!/^application\/json(?:\s*;|$)/i.test(response.headers.get('content-type')??'')||!response.body) {
    void response.body?.cancel().catch(()=>{});
    throw error();
  }
  const claimed=response.headers.get('content-length');
  if(claimed!==null&&(!/^\d+$/.test(claimed)||Number(claimed)>MAX_RESPONSE_BYTES)){
    void response.body.cancel().catch(()=>{});
    throw error();
  }
  const reader=response.body.getReader(), decoder=new TextDecoder('utf-8',{fatal:true});
  let bytes=0, text='';
  try{
    while(true){
      const result=await reader.read();
      if(result.done) break;
      bytes+=result.value.byteLength;
      if(bytes>MAX_RESPONSE_BYTES)throw error();
      text+=decoder.decode(result.value,{stream:true});
    }
    return JSON.parse(text+decoder.decode());
  } catch {
    void reader.cancel().catch(()=>{});
    throw error();
  } finally {
    reader.releaseLock();
  }
}

function priceCents(input) {
  // Provider uses a decimal string. Also accept a JSON number with <= 2
  // decimals, but normalize via a string instead of rounding floating values.
  const raw=typeof input==='number'?String(input):input;
  if(typeof raw!=='string'||!/^\d{1,8}(?:\.\d{1,2})?$/.test(raw)) throw error();
  const [whole,fraction='']=raw.split('.');
  const cents=Number(whole)*100+Number(fraction.padEnd(2,'0'));
  if(!limit(cents,0,2_147_483_647)) throw error();
  return cents;
}

function mapOptions(data, allowed) {
  if(!Array.isArray(data)||data.length>120) throw error();
  const result=[], seen=new Set();
  for(const option of data){
    if(!record(option)||!limit(option.id,1,2_147_483_647)) throw error();
    if(!allowed.has(option.id)) continue;
    if(seen.has(option.id)) throw error();
    seen.add(option.id);
    // No rate is available from carriers that explicitly report errors.
    if(typeof option.error==='string'&&option.error.trim()) continue;
    const method=option.name, carrier=option.company?.name;
    if(!['BRL','R$'].includes(option.currency)||!limit(option.custom_delivery_time,1,365)||
       typeof method!=='string'||!method.trim()||typeof carrier!=='string'||!carrier.trim()||
       /[\x00-\x1f\x7f]/.test(method+carrier)) throw error();
    const label=carrier.trim()+' — '+method.trim();
    if(label.length>100) throw error();
    result.push({id:'melhor-envio-'+option.id,label,cost_cents:priceCents(option.custom_price),
      delivery_business_days:option.custom_delivery_time});
  }
  return result.sort((a,b)=>a.cost_cents-b.cost_cents||a.delivery_business_days-b.delivery_business_days||a.id.localeCompare(b.id));
}

/**
 * Optional, read-only quote adapter. The caller must use trusted server-side
 * lookupPackages(ids,{signal}), returning Map<variant UUID, {widthMm,heightMm,
 * lengthMm,weightGrams,insuredValueCents}>. No guessed measures or user-provided
 * prices. getAccessToken({signal,environment}) supplies the corresponding
 * scoped token via server-only credentials. Nothing is sent until quote(),
 * and only the calculate endpoint is implemented (no labels/orders/payment).
 */
export function createMelhorEnvioShipping({
  environment='sandbox',enableProduction=false,originPostalCode,serviceIds,
  contactEmail,appName=site.name.normalize('NFD').replace(/[^A-Za-z0-9 ._-]/g,'').trim().slice(0,64)||'Loja',lookupPackages,getAccessToken,
  fetchImpl=globalThis.fetch,timeoutMs=3500,
}={}){
  const from=postal(originPostalCode);
  if(!Object.hasOwn(urls,environment)||(environment==='production'&&enableProduction!==true)||
     !Array.isArray(serviceIds)||!limit(serviceIds.length,1,12)||
     serviceIds.some(id=>!limit(id,1,2_147_483_647))||new Set(serviceIds).size!==serviceIds.length||
     typeof contactEmail!=='string'||contactEmail.length>254||
     !/^[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,63}$/.test(contactEmail)||
     typeof appName!=='string'||!/^[A-Za-z0-9][A-Za-z0-9 ._-]{0,63}$/.test(appName)||
     typeof lookupPackages!=='function'||typeof getAccessToken!=='function'||
     typeof fetchImpl!=='function'||!limit(timeoutMs,20,12_000)) throw error();
  const allowed=new Set(serviceIds), services=[...allowed].join(',');
  return Object.freeze({
    simulated:environment==='sandbox',
    async quote({postalCode,items,signal:callerSignal}={}){
      const to=postal(postalCode), byVariant=quantities(items);
      const controller=new AbortController();
      const signal=callerSignal ? AbortSignal.any([callerSignal,controller.signal]) : controller.signal;
      const timer=setTimeout(()=>controller.abort(),timeoutMs);
      let onAbort;
      const aborted=new Promise((_,reject)=>{
        onAbort=()=>reject(error());
        if(signal.aborted)onAbort();
        else signal.addEventListener('abort',onAbort,{once:true});
      });
      try{
        return await Promise.race([aborted,(async()=>{
          signal.throwIfAborted();
          const packages=await lookupPackages([...byVariant.keys()],{signal});
          signal.throwIfAborted();
          const products=productPackets(byVariant,packages);
          const token=await getAccessToken({signal,environment});
          signal.throwIfAborted();
          if(typeof token!=='string'||token.length>8192||!/^[A-Za-z0-9._~+/-]+={0,2}$/.test(token))throw error();
          const response=await fetchImpl(urls[environment], {
            method:'POST',redirect:'error',signal,
            headers:{'Accept':'application/json','Content-Type':'application/json',
              'User-Agent':appName+' ('+contactEmail+')','Authorization':'Bearer '+token},
            body:JSON.stringify({from:{postal_code:from},to:{postal_code:to},products,
              options:{receipt:false,own_hand:false},services}),
          });
          return mapOptions(await limitedJson(response),allowed);
        })()]);
      }catch{
        // Never propagate token, CEP, provider response or internal lookup details.
        throw error();
      }finally{
        clearTimeout(timer);
        signal.removeEventListener('abort',onAbort);
      }
    },
  });
}
