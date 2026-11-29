import { useSyncExternalStore } from 'react';
import { AMMO, THROWABLES, type ThrowItem } from '@protocol';

/*
 * O arsenal de cada pessoa, só neste navegador: qual item está na mão (armado),
 * qual carimbo, e um espelho da munição. Quem manda na munição é o servidor; o
 * espelho só desenha os tomatinhos e evita mandar o que seria recusado.
 */

export interface ArsenalState {
  /** Item na mão: clicar na tela joga. null = mão vazia. */
  item: ThrowItem | null;
  stamp: number;
  /** Bandeja aberta. */
  open: boolean;
}

let state: ArsenalState = { item: null, stamp: 0, open: false };
const listeners = new Set<() => void>();
let ammo: { lvl: number; at: number } = { lvl: AMMO.max, at: Date.now() };

const emit = () => listeners.forEach((fn) => fn());

export function setArsenal(p: Partial<ArsenalState>) {
  state = { ...state, ...p };
  emit();
}

export function getArsenal() {
  return state;
}

export function useArsenal(): ArsenalState {
  return useSyncExternalStore(
    (fn) => {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
    () => state,
  );
}

export const costOf = (item: ThrowItem) => THROWABLES.find((t) => t.id === item)?.cost ?? 1;

/** Munição agora (fracionária). */
export function ammoNow(now = Date.now()): number {
  return Math.min(AMMO.max, ammo.lvl + (now - ammo.at) / AMMO.refillMs);
}

/** Tenta gastar; false = sem munição (não manda). */
export function spendLocal(cost: number): boolean {
  const lvl = ammoNow();
  if (lvl < cost) return false;
  ammo = { lvl: lvl - cost, at: Date.now() };
  emit();
  return true;
}

/** O servidor disse "espera X ms": alinha o espelho com ele. */
export function syncFromRetry(cost: number, retryMs: number) {
  ammo = { lvl: Math.max(0, cost - retryMs / AMMO.refillMs), at: Date.now() };
  emit();
}

/** Devolve (o servidor recusou por outro motivo). */
export function refundLocal(cost: number) {
  ammo = { lvl: Math.min(AMMO.max, ammoNow() + cost), at: Date.now() };
  emit();
}
