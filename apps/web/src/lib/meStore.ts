/** 余额的单一来源：顶栏、确认卡、充值闸门都读这里（design §15.4 实时显示）。 */

import { useSyncExternalStore } from "react";
import type { Me } from "./contracts";
import { api } from "./api";

let me: Me | null = null;
let loading = false;
const listeners = new Set<() => void>();

function emit() {
  for (const listener of listeners) listener();
}

export async function refreshMe(): Promise<Me> {
  loading = true;
  emit();
  try {
    me = await api.getMe();
    return me;
  } finally {
    loading = false;
    emit();
  }
}

export function setMe(next: Me): void {
  me = next;
  emit();
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function useMe(): { me: Me | null; loading: boolean } {
  const value = useSyncExternalStore(
    subscribe,
    () => me,
    () => me,
  );
  return { me: value, loading };
}
