"use client";

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import {
  ADMIN_LOCALE_STORAGE_KEY,
  convertAdminUiText,
  getDefaultAdminLocale,
  type AdminUiLocale,
} from "@/lib/admin-i18n";

interface AdminLocaleContextValue {
  adminLocale: AdminUiLocale;
  setAdminLocale: (next: AdminUiLocale) => void;
  toggleAdminLocale: () => void;
  t: (raw: string) => string;
}

const AdminLocaleContext = createContext<AdminLocaleContextValue | null>(null);

const SKIP_TAGS = new Set(["SCRIPT", "STYLE", "NOSCRIPT", "TEXTAREA", "CODE", "PRE"]);
const LOCALIZED_ATTRS = ["placeholder", "title", "aria-label"] as const;

function shouldSkipElement(el: Element | null): boolean {
  let cur: Element | null = el;
  while (cur) {
    if (SKIP_TAGS.has(cur.tagName)) return true;
    if (cur.getAttribute("data-preserve-locale") === "true") return true;
    cur = cur.parentElement;
  }
  return false;
}

export function AdminLocaleProvider({ children }: { children: ReactNode }) {
  const [adminLocale, setAdminLocaleState] = useState<AdminUiLocale>(() => getDefaultAdminLocale());
  const textStoreRef = useRef(new WeakMap<Text, { raw: string; rendered: string }>());
  const attrStoreRef = useRef(
    new WeakMap<Element, Map<string, { raw: string; rendered: string }>>(),
  );
  const isMutatingRef = useRef(false);

  useEffect(() => {
    try {
      const saved = localStorage.getItem(ADMIN_LOCALE_STORAGE_KEY);
      if (saved === "zh-HK" || saved === "zh-CN") {
        setAdminLocaleState(saved);
      }
    } catch {
      // ignore storage errors
    }
  }, []);

  const setAdminLocale = useCallback((next: AdminUiLocale) => {
    setAdminLocaleState(next);
    try {
      localStorage.setItem(ADMIN_LOCALE_STORAGE_KEY, next);
    } catch {
      // ignore storage errors
    }
  }, []);

  const toggleAdminLocale = useCallback(() => {
    setAdminLocaleState((prev) => {
      const next: AdminUiLocale = prev === "zh-HK" ? "zh-CN" : "zh-HK";
      try {
        localStorage.setItem(ADMIN_LOCALE_STORAGE_KEY, next);
      } catch {
        // ignore storage errors
      }
      return next;
    });
  }, []);

  const localizeTextNode = useCallback((node: Text, locale: AdminUiLocale) => {
    if (shouldSkipElement(node.parentElement)) return;
    const current = node.nodeValue;
    if (!current || !current.trim()) return;
    const store = textStoreRef.current;
    const prev = store.get(node);
    const raw = prev && prev.rendered === current ? prev.raw : current;
    const rendered = convertAdminUiText(raw, locale);
    store.set(node, { raw, rendered });
    if (node.nodeValue !== rendered) {
      node.nodeValue = rendered;
    }
  }, []);

  const localizeElementAttrs = useCallback((el: Element, locale: AdminUiLocale) => {
    if (shouldSkipElement(el)) return;
    let map = attrStoreRef.current.get(el);
    for (const attr of LOCALIZED_ATTRS) {
      const current = el.getAttribute(attr);
      if (!current || !current.trim()) continue;
      if (!map) {
        map = new Map();
        attrStoreRef.current.set(el, map);
      }
      const prev = map.get(attr);
      const raw = prev && prev.rendered === current ? prev.raw : current;
      const rendered = convertAdminUiText(raw, locale);
      map.set(attr, { raw, rendered });
      if (current !== rendered) {
        el.setAttribute(attr, rendered);
      }
    }
  }, []);

  const localizeSubtree = useCallback(
    (root: Node, locale: AdminUiLocale) => {
      if (root.nodeType === Node.TEXT_NODE) {
        localizeTextNode(root as Text, locale);
        return;
      }
      if (root.nodeType !== Node.ELEMENT_NODE && root.nodeType !== Node.DOCUMENT_FRAGMENT_NODE) {
        return;
      }
      if (root.nodeType === Node.ELEMENT_NODE) {
        const el = root as Element;
        if (shouldSkipElement(el)) return;
        localizeElementAttrs(el, locale);
      }
      const walker = document.createTreeWalker(
        root,
        NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT,
      );
      let cur: Node | null = walker.nextNode();
      while (cur) {
        if (cur.nodeType === Node.TEXT_NODE) {
          localizeTextNode(cur as Text, locale);
        } else if (cur.nodeType === Node.ELEMENT_NODE) {
          localizeElementAttrs(cur as Element, locale);
        }
        cur = walker.nextNode();
      }
    },
    [localizeElementAttrs, localizeTextNode],
  );

  useEffect(() => {
    document.documentElement.lang = adminLocale;
    document.title =
      adminLocale === "zh-HK"
        ? "ARTFCT Card-Intel · 卡庫管理中台"
        : "ARTFCT Card-Intel · 卡库 Web 管理系统";

    if (!document.body) return;
    isMutatingRef.current = true;
    try {
      localizeSubtree(document.body, adminLocale);
    } finally {
      isMutatingRef.current = false;
    }

    const observer = new MutationObserver((mutations) => {
      if (isMutatingRef.current) return;
      isMutatingRef.current = true;
      try {
        for (const m of mutations) {
          if (m.type === "characterData" && m.target.nodeType === Node.TEXT_NODE) {
            localizeTextNode(m.target as Text, adminLocale);
          } else if (m.type === "attributes" && m.target.nodeType === Node.ELEMENT_NODE) {
            localizeElementAttrs(m.target as Element, adminLocale);
          } else if (m.type === "childList") {
            m.addedNodes.forEach((n) => localizeSubtree(n, adminLocale));
          }
        }
      } finally {
        isMutatingRef.current = false;
      }
    });

    observer.observe(document.body, {
      subtree: true,
      childList: true,
      characterData: true,
      attributes: true,
      attributeFilter: [...LOCALIZED_ATTRS],
    });

    return () => observer.disconnect();
  }, [adminLocale, localizeElementAttrs, localizeSubtree, localizeTextNode]);

  const t = useCallback((raw: string) => convertAdminUiText(raw, adminLocale), [adminLocale]);

  const value = useMemo(
    () => ({ adminLocale, setAdminLocale, toggleAdminLocale, t }),
    [adminLocale, setAdminLocale, toggleAdminLocale, t],
  );

  return <AdminLocaleContext.Provider value={value}>{children}</AdminLocaleContext.Provider>;
}

export function useAdminLocale(): AdminLocaleContextValue {
  const ctx = useContext(AdminLocaleContext);
  if (!ctx) {
    const fallback = getDefaultAdminLocale();
    return {
      adminLocale: fallback,
      setAdminLocale: () => {},
      toggleAdminLocale: () => {},
      t: (raw: string) => convertAdminUiText(raw, fallback),
    };
  }
  return ctx;
}
