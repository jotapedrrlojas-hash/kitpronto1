import assert from 'node:assert/strict';
import {test} from 'node:test';
import {createMelhorEnvioShipping} from '../server/shipping-melhor-envio.mjs';

const v1='10101010-1010-4010-8010-101010101010';
const v2='20202020-2020-4020-8020-202020202020';
const parcel={widthMm:200,heightMm:130,lengthMm:320,weightGrams:800,insuredValueCents:14900};
const fixtures=new Map([[v1,parcel],[v2,{...parcel,widthMm:225,insuredValueCents:18990}]]);
const quoteFor=(items=[{variantId:v1,quantity:2}])=>({postalCode:'01001-000',items});
const success=(overrides={})=>({
  id:2,name:'SEDEX',currency:'R$',price:'10.99',delivery_time:1,custom_price:'18.90',
  custom_delivery_time:2,company:{id:1,name:'Correios'},...overrides,
});
const json=v=>new Response(JSON.stringify(v),{headers:{'Content-Type':'application/json; charset=utf-8'}});
const config=(overrides={})=>({
  originPostalCode:'09080-001',serviceIds:[1,2],contactEmail:'support@example.test',
  lookupPackages:async ids=>new Map(ids.map(id=>[id,fixtures.get(id)])),
  getAccessToken:async()=> 'example.test-token',
  fetchImpl:async()=>json([success()]),
  ...overrides,
});

test('ships only known product measurements and returns custom BRL prices and deadlines in checkout shape',async()=>{
  const calls=[];
  const adapter=createMelhorEnvioShipping(config({
    getAccessToken:async ({environment,signal})=>{
      assert.equal(environment,'sandbox');assert.equal(signal.aborted,false);return 'sandbox.example';
    },
    fetchImpl:async (url,opts)=>{
      calls.push({url,opts});
      return json([success(),success({id:1,name:'PAC',custom_price:'12.50',custom_delivery_time:5}),
        success({id:99,custom_price:'0.01'})]);
    },
  }));
  assert.equal(adapter.simulated,true);
  assert.equal(calls.length,0);
  const offers=await adapter.quote({...quoteFor([{variantId:v1,quantity:1},{variantId:v1,quantity:2},{variantId:v2,quantity:1}]),
    email:'not-sent@example.test',postalAddress:'not sent'});
  assert.deepEqual(offers,[
    {id:'melhor-envio-1',label:'Correios — PAC',cost_cents:1250,delivery_business_days:5},
    {id:'melhor-envio-2',label:'Correios — SEDEX',cost_cents:1890,delivery_business_days:2},
  ]);
  const [{url,opts}]=calls;
  assert.equal(url,'https://sandbox.melhorenvio.com.br/api/v2/me/shipment/calculate');
  assert.equal(opts.method,'POST');assert.equal(opts.redirect,'error');
  assert.equal(opts.headers.Authorization,'Bearer sandbox.example');
  assert.equal(opts.headers['User-Agent'],'Kit Pronto (support@example.test)');
  assert.deepEqual(JSON.parse(opts.body),{
    from:{postal_code:'09080001'},to:{postal_code:'01001000'},
    products:[
      {id:'item-1',width:20,height:13,length:32,weight:0.8,insurance_value:149,quantity:3},
      {id:'item-2',width:22.5,height:13,length:32,weight:0.8,insurance_value:189.9,quantity:1},
    ],
    options:{receipt:false,own_hand:false},services:'1,2',
  });
  assert.doesNotMatch(opts.body,/example\.test|10101010|20202020|not sent/);
});

test('production requires explicit opt-in, fixed endpoint and a server-only token configuration',async()=>{
  assert.throws(()=>createMelhorEnvioShipping(config({environment:'production'})),/indisponível/);
  for(const value of ['PRODUCTION','toString','https://other.invalid']){
    assert.throws(()=>createMelhorEnvioShipping(config({environment:value,enableProduction:true})),/indisponível/);
  }
  assert.throws(()=>createMelhorEnvioShipping(config({serviceIds:[1,1]})),/indisponível/);
  assert.throws(()=>createMelhorEnvioShipping(config({serviceIds:['1']})),/indisponível/);
  assert.throws(()=>createMelhorEnvioShipping(config({originPostalCode:'00000-000'})),/indisponível/);
  assert.throws(()=>createMelhorEnvioShipping(config({contactEmail:'x@example.test\r\nignored'})),/indisponível/);
  const adapter=createMelhorEnvioShipping(config({
    environment:'production',enableProduction:true,
    fetchImpl:async url=>{assert.equal(url,'https://melhorenvio.com.br/api/v2/me/shipment/calculate');return json([])},
  }));
  assert.equal(adapter.simulated,false);
  assert.deepEqual(await adapter.quote(quoteFor()),[]);
});

test('rejects invalid destinations and carts before accessing provider, and does not guess parcel data',async()=>{
  let fetches=0, lookups=0;
  const adapter=createMelhorEnvioShipping(config({
    lookupPackages:async()=>{lookups++;return new Map([[v1,{...parcel,weightGrams:NaN}]])},
    fetchImpl:async()=>{fetches++;return json([])},
  }));
  for(const input of [
    {...quoteFor(),postalCode:'00000-000'},
    {...quoteFor(),postalCode:'1234-5678'},
    quoteFor([]),quoteFor([{variantId:'invalid',quantity:2}]),quoteFor([{variantId:v1,quantity:1.5}]),
    quoteFor([{variantId:v1,quantity:51},{variantId:v1,quantity:49}]),
    quoteFor(Array(26).fill({variantId:v1,quantity:1})),
  ]) await assert.rejects(adapter.quote(input),/indisponível/);
  assert.equal(lookups,0);
  await assert.rejects(adapter.quote(quoteFor()),/indisponível/);
  await assert.rejects(adapter.quote(quoteFor([{variantId:v2,quantity:1}])),/indisponível/);
  assert.equal(fetches,0);
  assert.equal(lookups,2);
  for(const spec of [
    {...parcel,widthMm:0},{...parcel,lengthMm:2001},{...parcel,heightMm:1.5},{...parcel,insuredValueCents:-1},
    {...parcel,weightGrams:50000},
  ]) {
    const invalid=createMelhorEnvioShipping(config({lookupPackages:async()=>new Map([[v1,spec]]),
      fetchImpl:async()=>{fetches++;return json([])}}));
    await assert.rejects(invalid.quote(quoteFor([{variantId:v1,quantity:5}])),/indisponível/);
  }
  assert.equal(fetches,0);
});

test('filters unoffered services and rejects malformed accepted quotes without leaking provider errors',async()=>{
  const call=payload=>createMelhorEnvioShipping(config({fetchImpl:async()=>json(payload)})).quote(quoteFor());
  assert.deepEqual(await call([{id:2,error:'customer or carrier diagnostic'},{id:99}]),[]);
  for(const item of [
    success({currency:'USD'}), success({custom_price:'18.901'}), success({custom_price:'1,90'}),
    success({custom_price:null}),success({custom_price:'-1'}),success({custom_delivery_time:0}),
    success({custom_delivery_time:2.5}),success({company:null}),success({name:'\u0001bad'}),
  ]) await assert.rejects(call([item]),{message:'Cotação de frete indisponível.'});
  await assert.rejects(call([success(),success()]),/indisponível/);
  await assert.rejects(call({unknown:'provider detail'}),/indisponível/);
  for(const fetchImpl of [
    async()=>new Response('private provider details',{status:422}),
    async()=>new Response('<p>Not JSON</p>',{headers:{'Content-Type':'text/html'}}),
    async()=>new Response('[]',{headers:{'Content-Type':'application/json','Content-Length':String(2**21)}}),
    async()=>json('x'.repeat(520*1024)),
  ]) await assert.rejects(createMelhorEnvioShipping(config({fetchImpl})).quote(quoteFor()),{message:'Cotação de frete indisponível.'});
});

test('bounds time spent both waiting for credentials and awaiting an unresponsive provider',async()=>{
  for(const field of ['getAccessToken','fetchImpl']){
    const adapter=createMelhorEnvioShipping(config({timeoutMs:25,[field]:()=>new Promise(()=>{})}));
    await assert.rejects(adapter.quote(quoteFor()),/indisponível/);
  }
  let requests=0;
  const adapter=createMelhorEnvioShipping(config({fetchImpl:async()=>{requests++;return json([])}}));
  const controller=new AbortController();controller.abort('private cancellation reason');
  await assert.rejects(adapter.quote({...quoteFor(),signal:controller.signal}),{message:'Cotação de frete indisponível.'});
  assert.equal(requests,0);
});

test('compatible with the checkout quote boundary; sandbox rates cannot mount in production',async t=>{
  const {createCheckoutRouter}=await import('../server/checkout.mjs');
  const {once}=await import('node:events');
  const {default:express}=await import('express');
  const repo={publishedBySkus:async()=>[{
    sku:'CHUTEIRA-36',variant_id:v1,slug:'chuteira',product_name:'Chuteira',
    size_label:'36',color_label:'Verde',unit_price_cents:14900,unlimited_stock:true,available_quantity:0,
  }]};
  const shipping=createMelhorEnvioShipping(config());
  assert.throws(()=>createCheckoutRouter({repo,shipping,environment:'production'}),/simula|prévia/i);
  const preview=createCheckoutRouter({repo,shipping,preview:true,environment:'test'});
  const server=express().use(preview).listen(0,'127.0.0.1');
  await once(server,'listening');t.after(()=>server.close());
  const uri='http://127.0.0.1:'+server.address().port+'/checkout/quote';
  const request=await fetch(uri,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({
    postal_code:'09080-002',items:[{sku:'CHUTEIRA-36',quantity:2}],
  })});
  assert.equal(request.status,200);
  const result=await request.json();
  assert.equal(result.subtotal_cents,29800);
  assert.equal(result.simulation,true);
  assert.equal(result.order_created,false);
  assert.equal(result.shipping_status,'cotado');
  assert.equal(result.shipping_options[0].total_cents,31690);
});
