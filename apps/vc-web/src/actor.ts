import { inDemo } from "./case-mode";
import { useEffect, useState } from "react";

const STORAGE_KEY = "proofdeck_actor";
const EVENT_NAME = "proofdeck:actor";

export function getActor(zh = true): string {
  if (inDemo) return "Demo Analyst";
  try {
    const saved = window.localStorage.getItem(STORAGE_KEY)?.trim();
    if (saved) return saved;
  } catch {
    // Ignore storage access errors in restricted contexts.
  }
  return zh ? "分析师" : "Analyst";
}

export function setActor(name: string): string {
  if (inDemo) return "Demo Analyst";
  const clean = name.trim();
  try {
    if (clean) window.localStorage.setItem(STORAGE_KEY, clean);
    else window.localStorage.removeItem(STORAGE_KEY);
  } catch {
    // Ignore storage access errors.
  }
  window.dispatchEvent(new CustomEvent(EVENT_NAME, { detail: clean }));
  return clean;
}

export function useActor(zh: boolean): [string, (name: string) => void] {
  const [actor, setLocal] = useState(() => getActor(zh));
  useEffect(() => {
    setLocal(getActor(zh));
    const onChange = () => setLocal(getActor(zh));
    window.addEventListener(EVENT_NAME, onChange);
    return () => window.removeEventListener(EVENT_NAME, onChange);
  }, [zh]);
  return [
    actor,
    (next: string) => {
      const saved = setActor(next);
      setLocal(saved || getActor(zh));
    },
  ];
}
