// Gera os ícones PROVISÓRIOS do painel (admin-web/icone-*.png e favicon.ico): um lápis sobre fundo colorido,
// sem letra de marca, até chegarem os arquivos do logo definitivo. Uso: node scripts/gerar-icones-painel.mjs
import sharp from 'sharp';
import { writeFile } from 'node:fs/promises';

const lapis = (cor = '#1B3A6B') =>
  `<g transform="rotate(-45 256 256)"><rect x="216" y="96" width="80" height="250" rx="10" fill="${cor}"/>` +
  `<rect x="216" y="96" width="80" height="44" rx="10" fill="#FF6B35"/><polygon points="216,346 296,346 256,420" fill="#F4D9B0"/>` +
  `<polygon points="243,396 269,396 256,420" fill="${cor}"/></g>`;
const fundo = (r) => `<rect width="512" height="512" rx="${r}" fill="#FFD23F"/>`;
const svg = (corpo) => Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512">${corpo}</svg>`);

const dir = new URL('../admin-web/', import.meta.url);
const png = (corpo, tamanho) => sharp(svg(corpo)).resize(tamanho, tamanho).png().toBuffer();
const normal = fundo(112) + lapis();
const mascara = fundo(0) + `<g transform="translate(51 51) scale(.8)">${lapis()}</g>`; // área segura do ícone adaptável
const badge = lapis('#FFFFFF').replaceAll('#FF6B35', '#FFFFFF').replaceAll('#F4D9B0', '#FFFFFF'); // monocromático, fundo transparente

await writeFile(new URL('icone-192.png', dir), await png(normal, 192));
await writeFile(new URL('icone-512.png', dir), await png(normal, 512));
await writeFile(new URL('icone-apple-180.png', dir), await png(fundo(0) + lapis(), 180));
await writeFile(new URL('icone-mascara-512.png', dir), await png(mascara, 512));
await writeFile(new URL('icone-badge-96.png', dir), await png(badge, 96));
// favicon.ico com uma imagem PNG 64×64 dentro (formato ICO aceito pelos navegadores atuais).
const ico64 = await png(normal, 64);
const cab = Buffer.alloc(22);
cab.writeUInt16LE(0, 0); cab.writeUInt16LE(1, 2); cab.writeUInt16LE(1, 4);
cab.writeUInt8(64, 6); cab.writeUInt8(64, 7); cab.writeUInt8(0, 8); cab.writeUInt8(0, 9);
cab.writeUInt16LE(1, 10); cab.writeUInt16LE(32, 12); cab.writeUInt32LE(ico64.length, 14); cab.writeUInt32LE(22, 18);
await writeFile(new URL('favicon.ico', dir), Buffer.concat([cab, ico64]));
console.log('Ícones provisórios do painel gerados em admin-web/.');
