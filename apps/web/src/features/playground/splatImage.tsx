import { flushSync } from 'react-dom';
import { createRoot, type Root } from 'react-dom/client';
import type { ThrowItem } from '@protocol';
import { SplatArt } from './throwArt.tsx';

/*
 * Cada marca vira UMA imagem: o SVG é montado uma vez num elemento solto
 * (fora da página, sem estilo nem pintura), serializado e usado como <img>.
 * Na tela fica um único nó, decodificado fora da thread principal, em vez de
 * dezenas de formas SVG vivas que o navegador repintaria e recalcularia.
 * Chamar fora da renderização do React (no evento do arremesso), por causa do flushSync.
 */

let host: HTMLDivElement | null = null;
let root: Root | null = null;
const cache = new Map<string, string>();

export function splatImage(id: string, item: ThrowItem, st?: number): string {
  const hit = cache.get(id);
  if (hit) return hit;
  if (!host) {
    host = document.createElement('div');
    root = createRoot(host);
  }
  flushSync(() => root!.render(<SplatArt id={id} item={item} st={st} />));
  const svg = host.querySelector('svg');
  if (!svg) return '';
  svg.setAttribute('xmlns', 'http://www.w3.org/2000/svg');
  svg.setAttribute('width', '260');
  svg.setAttribute('height', '260');
  svg.removeAttribute('class');
  const url = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(new XMLSerializer().serializeToString(svg))}`;
  cache.set(id, url);
  if (cache.size > 60) cache.delete(cache.keys().next().value as string);
  return url;
}
