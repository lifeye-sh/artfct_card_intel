"use client";

import Link from "next/link";
import { useCallback, useEffect, useMemo, useState } from "react";
import {
  ChevronLeft,
  ChevronRight,
  Download,
  Edit3,
  Eye,
  EyeOff,
  ExternalLink,
  ImagePlus,
  Layers,
  Lock,
  Monitor,
  Package,
  RefreshCw,
  Search,
  Smartphone,
  Sparkles,
  Table2,
  X,
} from "lucide-react";
import type { V1CardItem, V1SealedProductItem, V1SetItem } from "@/lib/catalog-v1";
import type { CatalogSortKey, UiLocale, UiSetCategory } from "@/lib/catalog-v1-core";
import { CardArtwork, SetCoverArtwork } from "@/components/CatalogMediaImage";

interface EraItem {
  id: string;
  label: string;
  count: number;
}

const BRAND_LANG_MATRIX: ReadonlyArray<{
  gameCode: string;
  shortLabel: string;
  label: string;
  languages: ReadonlyArray<{ code: string; label: string }>;
}> = [
  {
    gameCode: "PTCG",
    shortLabel: "宝可梦 PTCG",
    label: "宝可梦 PTCG",
    languages: [
      { code: "JP", label: "日文" },
      { code: "EN", label: "英文" },
      { code: "TC", label: "繁中" },
      { code: "SC", label: "简中" },
    ],
  },
  {
    gameCode: "OPCG",
    shortLabel: "航海王 OPCG",
    label: "航海王 OPCG",
    languages: [
      { code: "JP", label: "日文" },
      { code: "EN", label: "英文" },
      { code: "SC", label: "简中" },
      { code: "TC", label: "繁中" },
    ],
  },
  {
    gameCode: "YGO",
    shortLabel: "游戏王 YGO",
    label: "游戏王 YGO",
    languages: [
      { code: "JP", label: "日文" },
      { code: "EN", label: "英文" },
      { code: "SC", label: "简中" },
    ],
  },
  {
    gameCode: "LOR",
    shortLabel: "洛卡纳 LOR",
    label: "洛卡纳 LOR",
    languages: [
      { code: "EN", label: "英文" },
      { code: "JP", label: "日文" },
    ],
  },
  {
    gameCode: "RFB",
    shortLabel: "符文战场 RFB",
    label: "符文战场 RFB",
    languages: [
      { code: "EN", label: "英文" },
      { code: "SC", label: "简中" },
    ],
  },
  {
    gameCode: "MTG",
    shortLabel: "万智牌 MTG",
    label: "万智牌 MTG",
    languages: [{ code: "EN", label: "英文" }],
  },
  {
    gameCode: "WS",
    shortLabel: "黑白双翼 WS",
    label: "黑白双翼 WS",
    languages: [{ code: "EN", label: "英文" }],
  },
  {
    gameCode: "UA",
    shortLabel: "Union Arena",
    label: "Union Arena UA",
    languages: [{ code: "EN", label: "英文" }],
  },
];

const SEALED_CATEGORY_OPTIONS: ReadonlyArray<{
  code: "" | V1SealedProductItem["productCategory"];
  label: string;
  badgeLabel: string;
}> = [
  { code: "", label: "全部盒种", badgeLabel: "原封商品" },
  { code: "BOOSTER_BOX", label: "补充包原盒", badgeLabel: "补充包原盒" },
  { code: "SPECIAL_BOX", label: "纪念特别礼盒", badgeLabel: "纪念礼盒" },
  { code: "BLISTER_COLLECTION", label: "吊卡与收藏礼盒", badgeLabel: "收藏礼盒" },
  { code: "ETB_UPC", label: "顶级训练家箱 (ETB/UPC)", badgeLabel: "顶级收藏箱" },
  { code: "DECK_GIFT_SET", label: "构筑牌组礼盒", badgeLabel: "牌组礼盒" },
];

const SHRINK_WRAP_LABELS: Record<string, string> = {
  FACTORY_SHRINK: "原厂收缩膜",
  PULL_STRIP_SHRINK: "原厂易撕条收缩膜",
  TAPE_SEALED: "原厂封条",
  BLISTER_CARDED: "原厂吊卡塑封",
  OUTER_SLEEVE_SEALED: "原厂外封套",
};

function fmtHkd(v: number | null): string {
  if (v == null || !Number.isFinite(v)) return "—";
  return `HK$${Math.round(v).toLocaleString("en-US")}`;
}

function fmtMsrp(currency: string | null, amount: number | null): string | null {
  if (amount == null || !Number.isFinite(amount) || amount <= 0) return null;
  const ccy = (currency || "JPY").toUpperCase();
  if (ccy === "JPY") return `定价 ¥${Math.round(amount).toLocaleString("en-US")}`;
  if (ccy === "USD") return `定价 US$${amount.toLocaleString("en-US", { maximumFractionDigits: 2 })}`;
  if (ccy === "HKD") return `定价 HK$${Math.round(amount).toLocaleString("en-US")}`;
  if (ccy === "CNY") return `定价 ¥${Math.round(amount).toLocaleString("en-US")} CNY`;
  return `定价 ${ccy} ${amount}`;
}

function sealedCategoryBadge(cat: V1SealedProductItem["productCategory"]): string {
  return SEALED_CATEGORY_OPTIONS.find((o) => o.code === cat)?.badgeLabel ?? cat;
}

export function CatalogWysiwygClient() {
  // Primary Domain: Single Cards vs Factory-Sealed Boxes
  const [catalogDomain, setCatalogDomain] = useState<"cards" | "sealed">("cards");

  // WYSIWYG mode controls
  const [viewMode, setViewMode] = useState<"web" | "app" | "table">("web");
  const [uiLang, setUiLang] = useState<UiLocale>("zh-HK");
  const [showOverlay, setShowOverlay] = useState(true);

  // Level 1: Brand × Language (8 Canonical Brands)
  const [brand, setBrand] = useState("PTCG");
  const [lang, setLang] = useState("JP");

  // Level 2 & 3 (Single Cards): Eras, Category & Sets
  const [sets, setSets] = useState<V1SetItem[]>([]);
  const [eras, setEras] = useState<EraItem[]>([]);
  const [selectedEra, setSelectedEra] = useState<string>("");
  const [selectedCategory, setSelectedCategory] = useState<"all" | UiSetCategory>("all");
  const [activeSetId, setActiveSetId] = useState<string>("");
  const [loadingSets, setLoadingSets] = useState(false);

  // Level 4 (Single Cards): Cards, Pagination & Filters
  const [cards, setCards] = useState<V1CardItem[]>([]);
  const [totalCards, setTotalCards] = useState(0);
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(36);
  const [availableRarities, setAvailableRarities] = useState<string[]>([]);
  const [selectedRarities, setSelectedRarities] = useState<string[]>([]);
  const [sortKey, setSortKey] = useState<CatalogSortKey>("price_desc");
  const [inSetQuery, setInSetQuery] = useState("");
  const [loadingCards, setLoadingCards] = useState(false);

  // Sealed Catalog State (872 SKU Domain)
  const [sealedBrandFilter, setSealedBrandFilter] = useState<string>("PTCG");
  const [sealedLangFilter, setSealedLangFilter] = useState<string>("JP");
  const [sealedCategory, setSealedCategory] = useState<"" | V1SealedProductItem["productCategory"]>("");
  const [sealedQuery, setSealedQuery] = useState("");
  const [sealedProducts, setSealedProducts] = useState<V1SealedProductItem[]>([]);
  const [sealedTotal, setSealedTotal] = useState(0);
  const [sealedAllCount, setSealedAllCount] = useState<number>(872);
  const [sealedCategoryCounts, setSealedCategoryCounts] = useState<Record<string, number>>({});
  const [sealedPage, setSealedPage] = useState(1);
  const [loadingSealed, setLoadingSealed] = useState(false);

  // Global cross-language / slang search
  const [globalQuery, setGlobalQuery] = useState("");
  const [searchResults, setSearchResults] = useState<V1CardItem[] | null>(null);
  const [matchedAlias, setMatchedAlias] = useState<string | null>(null);
  const [didYouMean, setDidYouMean] = useState<string | null>(null);
  const [searchingGlobal, setSearchingGlobal] = useState(false);

  // Batch table selection (Single Cards)
  const [selectedCardIds, setSelectedCardIds] = useState<Set<string>>(new Set());
  const [batchRarity, setBatchRarity] = useState("");
  const [batchCardType, setBatchCardType] = useState("");
  const [batchSaving, setBatchSaving] = useState(false);

  // Right Instant Editor Drawer (Set, Card, or Sealed Box)
  const [drawerMode, setDrawerMode] = useState<"none" | "set" | "card" | "sealed">("none");
  const [editingSet, setEditingSet] = useState<V1SetItem | null>(null);
  const [editingCard, setEditingCard] = useState<V1CardItem | null>(null);
  const [editingSealed, setEditingSealed] = useState<V1SealedProductItem | null>(null);
  const [saving, setSaving] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [toast, setToast] = useState<{ kind: "ok" | "err"; text: string } | null>(null);
  const [cacheBust, setCacheBust] = useState(0);

  // Set edit form state
  const [setForm, setSetForm] = useState({
    set_name_tc: "",
    set_name_primary: "",
    release_group: "expansion",
    flagship_priority: 0,
    cover_type: "pack",
  });

  // Card edit form state
  const [cardForm, setCardForm] = useState({
    name_tc: "",
    name_sc: "",
    name_jp: "",
    name_en: "",
    rarity: "",
    card_type: "",
    illustrator: "",
  });

  // Sealed box edit form state
  const [sealedForm, setSealedForm] = useState({
    name_tc: "",
    name_sc: "",
    name_en: "",
    name_jp: "",
    product_category: "BOOSTER_BOX" as V1SealedProductItem["productCategory"],
    set_code: "",
    packs_count: "",
    promo_cards_count: "0",
    shrink_wrap_standard: "FACTORY_SHRINK",
    msrp_currency: "JPY",
    msrp_amount: "",
  });

  const activeBrandEntry = useMemo(
    () => BRAND_LANG_MATRIX.find((b) => b.gameCode === brand) ?? BRAND_LANG_MATRIX[0],
    [brand],
  );

  const selectBrand = (nextGameCode: string) => {
    const entry = BRAND_LANG_MATRIX.find((b) => b.gameCode === nextGameCode) ?? BRAND_LANG_MATRIX[0];
    setBrand(entry.gameCode);
    if (!entry.languages.some((l) => l.code === lang)) {
      setLang(entry.languages[0]?.code ?? "EN");
    }
  };

  // Fetch global sealed count once for the top domain badge & sync URL ?domain=sealed&q=...
  useEffect(() => {
    if (typeof window !== "undefined") {
      const sp = new URLSearchParams(window.location.search);
      const qDomain = sp.get("domain");
      const qSearch = sp.get("q")?.trim();
      if (qDomain === "sealed") {
        setCatalogDomain("sealed");
        if (qSearch) {
          setSealedBrandFilter("ALL");
          setSealedLangFilter("ALL");
          setSealedQuery(qSearch);
        }
      }
    }
    fetch("/api/v1/sealed?limit=1&includeContents=false", { cache: "no-store" })
      .then((r) => r.json())
      .then((d: { totalCount?: number }) => {
        if (typeof d.totalCount === "number" && d.totalCount > 0) {
          setSealedAllCount(d.totalCount);
        }
      })
      .catch(() => {});
  }, []);

  const loadSets = useCallback(async (keepSetId?: string) => {
    setLoadingSets(true);
    try {
      const qs = new URLSearchParams({
        brand,
        lang,
        includeAdminMeta: "1",
        includeEmpty: showOverlay ? "1" : "0",
      });
      const res = await fetch(`/api/v1/sets?${qs.toString()}`, { cache: "no-store" });
      const json = (await res.json()) as { sets?: V1SetItem[]; eras?: EraItem[]; error?: string };
      const nextSets = json.sets ?? [];
      const nextEras = json.eras ?? [];
      setSets(nextSets);
      setEras(nextEras);
      if (json.error) setToast({ kind: "err", text: json.error });

      if (keepSetId && nextSets.some((s) => s.id === keepSetId)) {
        setActiveSetId(keepSetId);
      } else {
        setSelectedEra("");
        const firstSet = nextSets[0];
        setActiveSetId(firstSet?.id ?? "");
      }
    } finally {
      setLoadingSets(false);
    }
  }, [brand, lang, showOverlay]);

  useEffect(() => {
    if (catalogDomain !== "cards") return;
    setSelectedRarities([]);
    setInSetQuery("");
    void loadSets();
  }, [catalogDomain, loadSets]);

  const visibleSets = useMemo(() => {
    return sets.filter((s) => {
      if (selectedEra && (s.seriesEra || "Other") !== selectedEra) return false;
      if (selectedCategory !== "all" && s.setCategory !== selectedCategory) return false;
      if (!showOverlay && s.cardCount === 0) return false;
      return true;
    });
  }, [sets, selectedEra, selectedCategory, showOverlay]);

  useEffect(() => {
    if (visibleSets.length > 0 && !visibleSets.some((s) => s.id === activeSetId)) {
      setActiveSetId(visibleSets[0].id);
    }
  }, [visibleSets, activeSetId]);

  const activeSet = useMemo(
    () => sets.find((s) => s.id === activeSetId) ?? null,
    [sets, activeSetId],
  );

  useEffect(() => {
    setPage(1);
  }, [activeSetId, sortKey, selectedRarities, inSetQuery, pageSize, searchResults]);

  const loadCards = useCallback(async () => {
    if (catalogDomain !== "cards") return;
    if (!activeSetId) {
      setCards([]);
      setTotalCards(0);
      return;
    }
    setLoadingCards(true);
    try {
      const qs = new URLSearchParams({
        set: activeSetId,
        sort: sortKey,
        uiLang,
        includeAdminMeta: "1",
        limit: String(pageSize),
        offset: String((page - 1) * pageSize),
      });
      if (selectedRarities.length > 0) qs.set("rarity", selectedRarities.join(","));
      if (inSetQuery.trim()) qs.set("q", inSetQuery.trim());
      const res = await fetch(`/api/v1/cards?${qs.toString()}`, { cache: "no-store" });
      const json = (await res.json()) as {
        cards?: V1CardItem[];
        totalCount?: number;
        availableRarities?: string[];
      };
      setCards(json.cards ?? []);
      setTotalCards(json.totalCount ?? 0);
      setAvailableRarities(json.availableRarities ?? []);
      setSelectedCardIds(new Set());
    } finally {
      setLoadingCards(false);
    }
  }, [catalogDomain, activeSetId, sortKey, uiLang, selectedRarities, inSetQuery, page, pageSize]);

  useEffect(() => {
    void loadCards();
  }, [loadCards]);

  // Reset sealed page on filter change
  useEffect(() => {
    setSealedPage(1);
  }, [sealedBrandFilter, sealedLangFilter, sealedCategory, sealedQuery, pageSize]);

  const loadSealed = useCallback(async () => {
    if (catalogDomain !== "sealed") return;
    setLoadingSealed(true);
    try {
      const qs = new URLSearchParams({
        uiLang,
        includeContents: "true",
        includeAdminMeta: "1",
        limit: String(pageSize),
        offset: String((sealedPage - 1) * pageSize),
      });
      if (sealedBrandFilter && sealedBrandFilter !== "ALL") qs.set("brand", sealedBrandFilter);
      if (sealedLangFilter && sealedLangFilter !== "ALL") qs.set("lang", sealedLangFilter);
      if (sealedCategory) qs.set("category", sealedCategory);
      if (sealedQuery.trim()) qs.set("q", sealedQuery.trim());

      const res = await fetch(`/api/v1/sealed?${qs.toString()}`, { cache: "no-store" });
      const json = (await res.json()) as {
        totalCount?: number;
        categories?: Array<{ category: string; count: number }>;
        products?: V1SealedProductItem[];
        error?: string;
      };
      if (json.error) setToast({ kind: "err", text: json.error });
      setSealedProducts(json.products ?? []);
      setSealedTotal(json.totalCount ?? 0);
      const map: Record<string, number> = {};
      for (const c of json.categories ?? []) {
        map[c.category] = c.count;
      }
      setSealedCategoryCounts(map);
    } finally {
      setLoadingSealed(false);
    }
  }, [
    catalogDomain,
    uiLang,
    pageSize,
    sealedPage,
    sealedBrandFilter,
    sealedLangFilter,
    sealedCategory,
    sealedQuery,
  ]);

  useEffect(() => {
    void loadSealed();
  }, [loadSealed]);

  const runGlobalSearch = async (qStr: string) => {
    const trimmed = qStr.trim();
    if (!trimmed) {
      setSearchResults(null);
      setMatchedAlias(null);
      setDidYouMean(null);
      return;
    }
    if (catalogDomain === "sealed") {
      setSealedQuery(trimmed);
      return;
    }
    setSearchingGlobal(true);
    try {
      const qs = new URLSearchParams({ q: trimmed, uiLang, limit: "60" });
      const res = await fetch(`/api/v1/search?${qs.toString()}`, { cache: "no-store" });
      const json = (await res.json()) as {
        results?: V1CardItem[];
        matchedAlias?: string | null;
        didYouMean?: string | null;
      };
      setSearchResults(json.results ?? []);
      setMatchedAlias(json.matchedAlias ?? null);
      setDidYouMean(json.didYouMean ?? null);
    } finally {
      setSearchingGlobal(false);
    }
  };

  const openSetEditor = (s: V1SetItem) => {
    setEditingSet(s);
    setSetForm({
      set_name_tc: s.nameTc ?? "",
      set_name_primary: s.name,
      release_group: s.releaseGroup ?? "expansion",
      flagship_priority: s.flagshipPriority,
      cover_type: s.coverType ?? "pack",
    });
    setDrawerMode("set");
  };

  const openCardEditor = (c: V1CardItem) => {
    setEditingCard(c);
    setCardForm({
      name_tc: c.nameTc ?? "",
      name_sc: c.nameSc ?? "",
      name_jp: c.nameJp ?? "",
      name_en: c.nameEn ?? "",
      rarity: c.rarity ?? "",
      card_type: c.cardType ?? "",
      illustrator: c.illustrator ?? "",
    });
    setDrawerMode("card");
  };

  const openSealedEditor = (box: V1SealedProductItem) => {
    setEditingSealed(box);
    setSealedForm({
      name_tc: box.nameTc ?? "",
      name_sc: box.nameSc ?? "",
      name_en: box.nameEn ?? "",
      name_jp: box.nameJp ?? "",
      product_category: box.productCategory,
      set_code: box.setCode,
      packs_count: box.packsCount != null ? String(box.packsCount) : "",
      promo_cards_count: String(box.promoCardsCount ?? 0),
      shrink_wrap_standard: box.shrinkWrapStandard || "FACTORY_SHRINK",
      msrp_currency: box.msrpCurrency ?? "JPY",
      msrp_amount: box.msrpAmount != null ? String(box.msrpAmount) : "",
    });
    setDrawerMode("sealed");
  };

  const saveSetEdit = async () => {
    if (!editingSet) return;
    setSaving(true);
    setToast(null);
    try {
      const res = await fetch(`/api/admin/sets/${encodeURIComponent(editingSet.id)}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          patch: {
            set_name_tc: setForm.set_name_tc.trim() || null,
            set_name_primary: setForm.set_name_primary.trim() || editingSet.name,
            release_group: setForm.release_group,
            flagship_priority: Number(setForm.flagship_priority) || 0,
            cover_type: setForm.cover_type || null,
          },
        }),
      });
      const json = (await res.json()) as { ok?: boolean; error?: string; auditLogId?: number | null };
      if (!res.ok || !json.ok) {
        setToast({ kind: "err", text: json.error ?? "保存系列失败" });
        return;
      }
      setToast({
        kind: "ok",
        text: `已保存系列 ${editingSet.code} 并自动加人工锁（审计 #${json.auditLogId ?? "-"}），Web/App 预览已实时同步`,
      });
      await loadSets(editingSet.id);
    } finally {
      setSaving(false);
    }
  };

  const saveCardEdit = async () => {
    if (!editingCard) return;
    setSaving(true);
    setToast(null);
    try {
      const res = await fetch(`/api/admin/cards/${encodeURIComponent(editingCard.canonicalId)}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          patch: {
            name_tc: cardForm.name_tc.trim() || null,
            name_sc: cardForm.name_sc.trim() || null,
            name_jp: cardForm.name_jp.trim() || null,
            name_en: cardForm.name_en.trim() || null,
            rarity: cardForm.rarity.trim() || null,
            card_type: cardForm.card_type.trim() || null,
            illustrator: cardForm.illustrator.trim() || null,
          },
        }),
      });
      const json = (await res.json()) as { ok?: boolean; error?: string; auditLogId?: number | null };
      if (!res.ok || !json.ok) {
        setToast({ kind: "err", text: json.error ?? "保存卡牌失败" });
        return;
      }
      setToast({
        kind: "ok",
        text: `已保存 ${editingCard.canonicalId} 并自动加锁（审计 #${json.auditLogId ?? "-"}），图鉴画面已同步`,
      });
      await loadCards();
    } finally {
      setSaving(false);
    }
  };

  const saveSealedEdit = async () => {
    if (!editingSealed) return;
    setSaving(true);
    setToast(null);
    try {
      const packsVal = sealedForm.packs_count.trim() ? Number(sealedForm.packs_count.trim()) : null;
      const promoVal = sealedForm.promo_cards_count.trim() ? Number(sealedForm.promo_cards_count.trim()) : 0;
      const msrpVal = sealedForm.msrp_amount.trim() ? Number(sealedForm.msrp_amount.trim()) : null;

      const res = await fetch(`/api/admin/sealed/${encodeURIComponent(editingSealed.sealedCanonicalId)}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          patch: {
            name_tc: sealedForm.name_tc.trim() || editingSealed.nameTc,
            name_sc: sealedForm.name_sc.trim() || editingSealed.nameSc,
            name_en: sealedForm.name_en.trim() || editingSealed.nameEn,
            name_jp: sealedForm.name_jp.trim() || null,
            product_category: sealedForm.product_category,
            set_code: sealedForm.set_code.trim() || editingSealed.setCode,
            packs_count: Number.isFinite(packsVal) ? packsVal : null,
            promo_cards_count: Number.isFinite(promoVal) ? promoVal : 0,
            shrink_wrap_standard: sealedForm.shrink_wrap_standard,
            msrp_currency: msrpVal != null ? (sealedForm.msrp_currency.trim() || "JPY") : null,
            msrp_amount: Number.isFinite(msrpVal) ? msrpVal : null,
          },
        }),
      });
      const json = (await res.json()) as { ok?: boolean; error?: string; auditLogId?: number | null };
      if (!res.ok || !json.ok) {
        setToast({ kind: "err", text: json.error ?? "保存原封卡盒失败" });
        return;
      }
      setToast({
        kind: "ok",
        text: `已保存原封卡盒 ${editingSealed.setCode} 并自动加人工锁（审计 #${json.auditLogId ?? "-"}）`,
      });
      await loadSealed();
    } finally {
      setSaving(false);
    }
  };

  const handleUploadImage = async (
    file: File,
    targetType: "set_cover" | "set_symbol" | "card" | "sealed_cover",
    targetId: string,
  ) => {
    setUploading(true);
    setToast(null);
    try {
      const fd = new FormData();
      fd.append("file", file);
      fd.append("targetType", targetType);
      fd.append("targetId", targetId);
      const res = await fetch("/api/admin/media/upload", { method: "POST", body: fd });
      const json = (await res.json()) as {
        ok?: boolean;
        relativePath?: string;
        archivedPath?: string | null;
        error?: string;
      };
      if (!res.ok || !json.ok) {
        setToast({ kind: "err", text: json.error ?? "OSS 上传失败" });
        return;
      }
      setCacheBust((n) => n + 1);
      setToast({
        kind: "ok",
        text: `已转 WebP 并上传至 ${json.relativePath}${json.archivedPath ? "（旧图已归档）" : ""}`,
      });
      if (targetType === "card") await loadCards();
      else if (targetType === "sealed_cover") await loadSealed();
      else await loadSets(targetId);
    } finally {
      setUploading(false);
    }
  };

  const handleBatchUpdate = async () => {
    if (selectedCardIds.size === 0) return;
    const patch: Record<string, string | null> = {};
    if (batchRarity.trim()) patch.rarity = batchRarity.trim();
    if (batchCardType.trim()) patch.card_type = batchCardType.trim();
    if (Object.keys(patch).length === 0) {
      setToast({ kind: "err", text: "请至少填写批量修改的罕贵度或卡种" });
      return;
    }
    setBatchSaving(true);
    try {
      const res = await fetch("/api/admin/cards/batch", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ canonicalIds: [...selectedCardIds], patch }),
      });
      const json = (await res.json()) as { ok?: boolean; updatedCount?: number; error?: string };
      if (!res.ok || !json.ok) {
        setToast({ kind: "err", text: json.error ?? "批量修改失败" });
        return;
      }
      setToast({ kind: "ok", text: `批量更新成功：已修改 ${json.updatedCount ?? 0} 张卡牌并写入审计锁` });
      setBatchRarity("");
      setBatchCardType("");
      await loadCards();
    } finally {
      setBatchSaving(false);
    }
  };

  const activeTotalCount =
    catalogDomain === "sealed"
      ? sealedTotal
      : searchResults !== null
        ? searchResults.length
        : totalCards;
  const activeCurrentPage = catalogDomain === "sealed" ? sealedPage : page;
  const totalPages = Math.max(1, Math.ceil(activeTotalCount / pageSize));
  const safePage = Math.min(Math.max(activeCurrentPage, 1), totalPages);

  const displayCards = useMemo(() => {
    if (searchResults !== null) {
      const start = (safePage - 1) * pageSize;
      return searchResults.slice(start, start + pageSize);
    }
    return cards;
  }, [searchResults, cards, safePage, pageSize]);

  const currentSliceLength = catalogDomain === "sealed" ? sealedProducts.length : displayCards.length;
  const pageRangeStart = activeTotalCount === 0 ? 0 : (safePage - 1) * pageSize + 1;
  const pageRangeEnd = Math.min(activeTotalCount, (safePage - 1) * pageSize + currentSliceLength);

  const setActivePage = (nextPage: number | ((p: number) => number)) => {
    if (catalogDomain === "sealed") {
      setSealedPage(nextPage);
    } else {
      setPage(nextPage);
    }
  };

  const pageNumbers = useMemo(() => {
    const out: Array<number | "ellipsis"> = [];
    if (totalPages <= 7) {
      for (let i = 1; i <= totalPages; i++) out.push(i);
      return out;
    }
    out.push(1);
    const left = Math.max(2, safePage - 1);
    const right = Math.min(totalPages - 1, safePage + 1);
    if (left > 2) out.push("ellipsis");
    for (let i = left; i <= right; i++) out.push(i);
    if (right < totalPages - 1) out.push("ellipsis");
    out.push(totalPages);
    return out;
  }, [totalPages, safePage]);

  const imgSrc = (url: string | null) => {
    if (!url) return null;
    if (cacheBust <= 0) return url;
    return `${url}${url.includes("?") ? "&" : "?"}v=${cacheBust}`;
  };

  const preserveDataLocale = uiLang !== "zh-HK" ? "true" : undefined;

  return (
    <div className="flex h-full flex-col gap-3">
      {/* Top WYSIWYG Toolbar */}
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-4 py-3">
        <div className="flex flex-wrap items-center gap-3">
          <span className="text-base font-semibold tracking-tight">图鉴所见即所得工作台</span>

          {/* Primary Domain Switcher: Single Cards vs Factory-Sealed Boxes */}
          <div className="inline-flex rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-1 text-xs">
            <button
              type="button"
              onClick={() => {
                setCatalogDomain("cards");
                setDrawerMode("none");
              }}
              className={`inline-flex items-center gap-1.5 rounded-md px-3 py-1 font-semibold transition-colors ${
                catalogDomain === "cards"
                  ? "bg-[var(--text-primary)] text-[var(--bg-surface)]"
                  : "text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
              }`}
            >
              <Layers className="h-3.5 w-3.5" />
              <span>单卡图鉴</span>
            </button>
            <button
              type="button"
              onClick={() => {
                setCatalogDomain("sealed");
                setSearchResults(null);
                setDrawerMode("none");
              }}
              className={`inline-flex items-center gap-1.5 rounded-md px-3 py-1 font-semibold transition-colors ${
                catalogDomain === "sealed"
                  ? "bg-[var(--text-primary)] text-[var(--bg-surface)]"
                  : "text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
              }`}
            >
              <Package className="h-3.5 w-3.5" />
              <span>原封卡盒</span>
              <span
                className={`rounded px-1.5 py-0.5 font-mono text-[10px] ${
                  catalogDomain === "sealed"
                    ? "bg-white/20 text-current"
                    : "bg-[var(--accent-soft)] text-[var(--accent-primary)]"
                }`}
              >
                {sealedAllCount}
              </span>
            </button>
          </div>

          {/* 3-Mode View Switcher */}
          <div className="inline-flex rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-1 text-xs">
            {[
              { id: "web" as const, label: "Web 图鉴预览", Icon: Monitor },
              { id: "app" as const, label: "App 390px 预览", Icon: Smartphone },
              { id: "table" as const, label: "批量表格", Icon: Table2 },
            ].map(({ id, label, Icon }) => (
              <button
                key={id}
                type="button"
                onClick={() => setViewMode(id)}
                className={`inline-flex items-center gap-1.5 rounded-md px-2.5 py-1 text-xs font-medium transition-colors ${
                  viewMode === id
                    ? "bg-[var(--accent-primary)] text-white"
                    : "text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                }`}
              >
                <Icon className="h-3.5 w-3.5" />
                {label}
              </button>
            ))}
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2 text-xs">
          {/* Preview Data Locale Switcher */}
          <select
            value={uiLang}
            onChange={(e) => setUiLang(e.target.value as UiLocale)}
            data-preserve-locale="true"
            className="rounded-lg border border-[var(--border-strong)] bg-[var(--bg-canvas)] px-2.5 py-1.5 outline-none"
            title="預覽數據語系（檢驗 App 多語標題顯示）"
          >
            <option value="zh-HK">預覽數據：繁中 (zh-HK)</option>
            <option value="zh-CN">预览数据：简中 (zh-CN)</option>
            <option value="en">Preview: English</option>
            <option value="ja">プレビュー：日本語</option>
          </select>

          <button
            type="button"
            onClick={() => setShowOverlay((v) => !v)}
            className={`inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1.5 font-medium ${
              showOverlay
                ? "border-amber-500/40 bg-amber-500/10 text-amber-700 dark:text-amber-300"
                : "border-[var(--border-strong)] text-[var(--text-secondary)]"
            }`}
          >
            {showOverlay ? <Eye className="h-3.5 w-3.5" /> : <EyeOff className="h-3.5 w-3.5" />}
            {showOverlay ? "运营标注：开" : "纯净用户视角"}
          </button>

          {/* Global Cross-Language / Slang Search (IME-safe) */}
          {catalogDomain === "cards" && (
            <form
              onSubmit={(e) => {
                e.preventDefault();
                void runGlobalSearch(globalQuery);
              }}
              className="flex items-center gap-1.5"
            >
              <div className="relative">
                <Search className="pointer-events-none absolute left-2.5 top-2 h-3.5 w-3.5 text-[var(--text-muted)]" />
                <input
                  type="text"
                  value={globalQuery}
                  onChange={(e) => setGlobalQuery(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" && (e.nativeEvent.isComposing || e.keyCode === 229)) {
                      e.preventDefault();
                    }
                  }}
                  placeholder="跨语种/俗称实测（如 梵高皮）"
                  className="w-52 rounded-lg border border-[var(--border-strong)] bg-[var(--bg-canvas)] py-1.5 pl-8 pr-6 text-xs outline-none focus:border-[var(--accent-primary)]"
                />
                {globalQuery && (
                  <button
                    type="button"
                    onClick={() => {
                      setGlobalQuery("");
                      setSearchResults(null);
                      setMatchedAlias(null);
                      setDidYouMean(null);
                    }}
                    className="absolute right-2 top-2 text-[var(--text-muted)] hover:text-[var(--text-primary)]"
                  >
                    <X className="h-3.5 w-3.5" />
                  </button>
                )}
              </div>
              <button
                type="submit"
                disabled={searchingGlobal}
                className="rounded-lg bg-[var(--accent-primary)] px-3 py-1.5 text-xs font-medium text-white hover:bg-[var(--accent-primary-hover)]"
              >
                搜
              </button>
            </form>
          )}
        </div>
      </div>

      {toast && (
        <div
          className={`rounded-lg border px-4 py-2 text-xs ${
            toast.kind === "ok"
              ? "border-emerald-500/40 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300"
              : "border-rose-500/40 bg-rose-500/10 text-rose-700 dark:text-rose-300"
          }`}
        >
          {toast.text}
        </div>
      )}

      {/* Main Split: Left WYSIWYG Canvas + Right Instant Editor Drawer */}
      <div className="flex min-h-0 flex-1 gap-4">
        <div className="flex min-w-0 flex-1 flex-col gap-3 overflow-y-auto">
          {/* =================================================================
              MODE A: FACTORY-SEALED BOXES & GIFT BOXES (`catalogDomain === "sealed"`)
              ================================================================= */}
          {catalogDomain === "sealed" ? (
            <>
              <div className="space-y-3 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-4">
                {/* Row 1: 8-Brand Filter Pills + Language Pills + Sync */}
                <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--border-subtle)] pb-3">
                  <div className="flex flex-wrap items-center gap-1.5 text-xs">
                    <button
                      type="button"
                      onClick={() => setSealedBrandFilter("ALL")}
                      className={`rounded-lg px-2.5 py-1 font-medium transition-colors ${
                        sealedBrandFilter === "ALL"
                          ? "bg-[var(--accent-primary)] text-white"
                          : "bg-[var(--bg-subtle)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                      }`}
                    >
                      全部品牌
                    </button>
                    {BRAND_LANG_MATRIX.filter((b) =>
                      ["PTCG", "OPCG", "YGO", "LOR", "RFB"].includes(b.gameCode),
                    ).map((b) => (
                      <button
                        key={b.gameCode}
                        type="button"
                        onClick={() => setSealedBrandFilter(b.gameCode)}
                        className={`rounded-lg px-2.5 py-1 font-medium transition-colors ${
                          sealedBrandFilter === b.gameCode
                            ? "bg-[var(--accent-primary)] text-white"
                            : "bg-[var(--bg-subtle)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                        }`}
                      >
                        {b.shortLabel}
                      </button>
                    ))}
                  </div>

                  <div className="flex flex-wrap items-center gap-1.5 text-xs">
                    {[
                      { code: "ALL", label: "全部语种" },
                      { code: "JP", label: "日文" },
                      { code: "EN", label: "英文" },
                      { code: "TC", label: "繁中" },
                      { code: "SC", label: "简中" },
                    ].map((l) => (
                      <button
                        key={l.code}
                        type="button"
                        onClick={() => setSealedLangFilter(l.code)}
                        className={`rounded-md px-2.5 py-1 font-medium ${
                          sealedLangFilter === l.code
                            ? "bg-[var(--text-primary)] text-[var(--bg-surface)]"
                            : "bg-[var(--bg-subtle)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                        }`}
                      >
                        {l.label}
                      </button>
                    ))}
                    <button
                      type="button"
                      onClick={() => void loadSealed()}
                      disabled={loadingSealed}
                      className="ml-2 inline-flex items-center gap-1 text-xs text-[var(--text-muted)] hover:text-[var(--text-primary)]"
                    >
                      <RefreshCw className={`h-3.5 w-3.5 ${loadingSealed ? "animate-spin" : ""}`} />
                      刷新
                    </button>
                  </div>
                </div>

                {/* Row 2: Box Category Filter + Search / Barcode Lookup */}
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex flex-wrap items-center gap-1.5 text-xs">
                    {SEALED_CATEGORY_OPTIONS.map((cat) => {
                      const active = sealedCategory === cat.code;
                      const cnt = cat.code ? sealedCategoryCounts[cat.code] : undefined;
                      return (
                        <button
                          key={cat.code || "ALL"}
                          type="button"
                          onClick={() => setSealedCategory(cat.code)}
                          className={`rounded-full px-3 py-1 font-medium transition-colors ${
                            active
                              ? "bg-[var(--accent-soft)] text-[var(--accent-primary)] ring-1 ring-[var(--accent-primary)]/40"
                              : "bg-[var(--bg-subtle)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                          }`}
                        >
                          {cat.label}
                          {cnt != null && !sealedCategory ? ` (${cnt})` : ""}
                        </button>
                      );
                    })}
                  </div>

                  <div className="flex flex-wrap items-center gap-2 text-xs">
                    <div className="relative">
                      <Search className="pointer-events-none absolute left-2.5 top-2 h-3.5 w-3.5 text-[var(--text-muted)]" />
                      <input
                        type="text"
                        value={sealedQuery}
                        onChange={(e) => setSealedQuery(e.target.value)}
                        onKeyDown={(e) => {
                          if (e.key === "Enter" && (e.nativeEvent.isComposing || e.keyCode === 229)) {
                            e.preventDefault();
                          }
                        }}
                        placeholder="搜礼盒名 / 系列码 / JAN·UPC 条码..."
                        className="w-60 rounded-lg border border-[var(--border-strong)] bg-[var(--bg-canvas)] py-1.5 pl-8 pr-6 text-xs outline-none focus:border-[var(--accent-primary)]"
                      />
                      {sealedQuery && (
                        <button
                          type="button"
                          onClick={() => setSealedQuery("")}
                          className="absolute right-2 top-2 text-[var(--text-muted)] hover:text-[var(--text-primary)]"
                        >
                          <X className="h-3.5 w-3.5" />
                        </button>
                      )}
                    </div>
                    <select
                      value={pageSize}
                      onChange={(e) => setPageSize(Number(e.target.value))}
                      className="rounded-lg border border-[var(--border-strong)] bg-[var(--bg-canvas)] px-2.5 py-1.5 text-xs outline-none"
                    >
                      <option value={24}>每页 24 款</option>
                      <option value={36}>每页 36 款</option>
                      <option value={60}>每页 60 款</option>
                      <option value={120}>每页 120 款</option>
                    </select>
                  </div>
                </div>
              </div>

              {/* Sealed Catalog Toolbar Summary */}
              <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-4 py-2.5 text-xs">
                <div className="flex items-center gap-2">
                  <span className="font-semibold">原封卡盒与特别纪念礼盒专库</span>
                  <span className="text-[var(--text-muted)]">
                    第 {pageRangeStart}–{pageRangeEnd} 款 / 共 {sealedTotal} 款
                  </span>
                </div>
                <span className="text-[var(--text-muted)]">
                  红线保护：严格隔离未开封单卡图，缺外盒图维持空白待补状态
                </span>
              </div>

              {/* Sealed Content: Table OR App 390px OR Web Grid */}
              {viewMode === "table" ? (
                <div className="overflow-x-auto rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-3">
                  <table className="w-full text-left text-xs">
                    <thead className="border-b border-[var(--border-subtle)] text-[11px] text-[var(--text-muted)]">
                      <tr>
                        <th className="py-2">外盒图</th>
                        <th className="py-2">系列码 / 主键</th>
                        <th className="py-2">商品名称 ({uiLang})</th>
                        <th className="py-2">盒种 / 封装规格</th>
                        <th className="py-2">内容物 / 条码</th>
                        <th className="py-2">核实行情 / 官方定价</th>
                        <th className="py-2 text-right">操作</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-[var(--border-subtle)]">
                      {sealedProducts.map((box) => (
                        <tr key={box.sealedCanonicalId} className="hover:bg-[var(--bg-subtle)]/60">
                          <td className="py-2">
                            <div className="h-12 w-12 overflow-hidden rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-subtle)]">
                              <SetCoverArtwork
                                src={imgSrc(box.imageUrl)}
                                alt={box.name}
                                coverType="pack"
                                setCode={box.setCode}
                                gameCode={box.gameCode}
                                langCode={box.langCode}
                                year={box.releaseYear}
                                compact
                              />
                            </div>
                          </td>
                          <td className="py-2 font-mono text-[11px]">
                            <div className="font-semibold">
                              {box.gameCode} · {box.langCode} · {box.setCode} ({box.releaseYear})
                            </div>
                            <div className="text-[10px] text-[var(--text-muted)]">{box.sealedCanonicalId}</div>
                          </td>
                          <td className="max-w-xs py-2 font-medium" data-preserve-locale={preserveDataLocale}>
                            {box.name}
                          </td>
                          <td className="py-2 text-[11px]">
                            <div>{sealedCategoryBadge(box.productCategory)}</div>
                            <div className="text-[var(--text-muted)]">
                              {SHRINK_WRAP_LABELS[box.shrinkWrapStandard] ?? box.shrinkWrapStandard}
                            </div>
                          </td>
                          <td className="py-2 text-[11px]">
                            <div>
                              {box.packsCount ? `${box.packsCount} 包` : "—"}
                              {box.promoCardsCount > 0 ? ` · 特典卡 ${box.promoCardsCount} 张` : ""}
                              {box.contents.length > 0 ? `（明细 ${box.contents.length} 项）` : ""}
                            </div>
                            {box.barcodes.length > 0 && (
                              <div className="font-mono text-[10px] text-[var(--text-muted)]">
                                {box.barcodes[0]}
                              </div>
                            )}
                          </td>
                          <td className="py-2 font-mono text-[11px]">
                            <div className="font-semibold">{fmtHkd(box.marketPriceHKD)}</div>
                            <div className="text-[10px] text-[var(--text-muted)]">
                              {fmtMsrp(box.msrpCurrency, box.msrpAmount) ?? "—"}
                            </div>
                          </td>
                          <td className="py-2 text-right">
                            <button
                              type="button"
                              onClick={() => openSealedEditor(box)}
                              className="rounded-md border border-[var(--border-strong)] px-2.5 py-1 text-[11px] font-medium hover:bg-[var(--bg-subtle)]"
                            >
                              编辑 / 换盒图
                            </button>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              ) : (
                <div
                  className={
                    viewMode === "app"
                      ? "mx-auto w-[390px] max-w-full rounded-[28px] border-[6px] border-zinc-800 bg-[var(--bg-surface)] p-3 shadow-lg dark:border-zinc-700"
                      : "rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-4"
                  }
                >
                  {viewMode === "app" && (
                    <div className="mb-3 flex items-center justify-between border-b border-[var(--border-subtle)] pb-2 text-xs text-[var(--text-muted)]">
                      <span className="font-semibold text-[var(--text-primary)]">原封卡盒 · App 390px 预览</span>
                      <span>共 {sealedTotal} 款</span>
                    </div>
                  )}

                  {loadingSealed ? (
                    <div className="py-12 text-center text-xs text-[var(--text-muted)]">正在加载原封卡盒专库...</div>
                  ) : sealedProducts.length === 0 ? (
                    <div className="py-12 text-center text-xs text-[var(--text-muted)]">当前筛选条件下暂无原封卡盒记录</div>
                  ) : (
                    <div
                      className={
                        viewMode === "app"
                          ? "grid grid-cols-2 gap-2.5"
                          : "grid grid-cols-2 gap-4 sm:grid-cols-3 lg:grid-cols-4 xl:grid-cols-5"
                      }
                    >
                      {sealedProducts.map((box) => {
                        const missingBoxImg = !box.imageUrl;
                        return (
                          <div
                            key={box.sealedCanonicalId}
                            onClick={() => openSealedEditor(box)}
                            className="group relative flex cursor-pointer flex-col rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-2.5 transition-all hover:border-[var(--accent-primary)]"
                          >
                            <div className="relative aspect-[4/3] w-full overflow-hidden rounded-lg bg-[var(--bg-subtle)] p-2">
                              <SetCoverArtwork
                                src={imgSrc(box.imageUrl)}
                                alt={box.name}
                                coverType="pack"
                                setCode={box.setCode}
                                gameCode={box.gameCode}
                                langCode={box.langCode}
                                year={box.releaseYear}
                              />
                              <span className="absolute left-1.5 top-1.5 rounded-md bg-zinc-900/85 px-2 py-0.5 text-[10px] font-medium text-white">
                                {sealedCategoryBadge(box.productCategory)}
                              </span>
                              {showOverlay && missingBoxImg && (
                                <span className="absolute right-1.5 top-1.5 rounded bg-rose-600 px-1.5 py-0.5 text-[9px] font-semibold text-white">
                                  缺外盒图
                                </span>
                              )}
                              {showOverlay && (box.lockedFields?.length ?? 0) > 0 && (
                                <span className="absolute bottom-1.5 left-1.5 rounded bg-black/75 px-1.5 py-0.5 text-[9px] text-amber-300">
                                  🔒 {box.lockedFields?.length}
                                </span>
                              )}
                              <span className="absolute bottom-1.5 right-1.5 rounded bg-black/75 p-1 text-white opacity-0 transition-opacity group-hover:opacity-100">
                                <Edit3 className="h-3 w-3" />
                              </span>
                            </div>

                            <div
                              className="mt-2 line-clamp-2 min-h-[32px] text-xs font-semibold leading-4"
                              title={box.name}
                              data-preserve-locale={preserveDataLocale}
                            >
                              {box.name}
                            </div>

                            <div className="mt-1 flex items-center justify-between text-[11px] text-[var(--text-muted)]">
                              <span className="truncate font-mono">
                                {box.setCode} · {box.releaseYear}
                                {box.packsCount ? ` · ${box.packsCount}包` : ""}
                              </span>
                              <span className="shrink-0 font-mono text-[10px]">{box.langCode}</span>
                            </div>

                            {viewMode !== "app" && (box.contents.length > 0 || box.barcodes.length > 0) && (
                              <div className="mt-1.5 flex flex-wrap items-center gap-1 text-[10px] text-[var(--text-muted)]">
                                {box.contents.length > 0 && (
                                  <span className="rounded bg-[var(--bg-subtle)] px-1.5 py-0.5">
                                    内容物 {box.contents.length} 项
                                  </span>
                                )}
                                {box.barcodes[0] && (
                                  <span className="rounded bg-[var(--bg-subtle)] px-1.5 py-0.5 font-mono">
                                    {box.barcodes[0]}
                                  </span>
                                )}
                              </div>
                            )}

                            <div className="mt-2 flex items-center justify-between border-t border-[var(--border-subtle)] pt-2 text-[11px]">
                              <span className="truncate text-[var(--text-muted)]">
                                {SHRINK_WRAP_LABELS[box.shrinkWrapStandard] ?? box.shrinkWrapStandard}
                              </span>
                              <span className="shrink-0 font-mono font-semibold text-[var(--text-primary)]">
                                {fmtHkd(box.marketPriceHKD)}
                              </span>
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  )}
                </div>
              )}
            </>
          ) : (
            /* =================================================================
               MODE B: SINGLE-CARD CATALOG (`catalogDomain === "cards"`)
               ================================================================= */
            <>
              {/* Global Search Results Banner */}
              {searchResults !== null && (
                <div className="rounded-xl border border-[var(--accent-primary)]/40 bg-[var(--accent-soft)] p-3 text-xs">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div>
                      <span className="font-semibold">全局跨语种/俗称检索结果：</span>
                      命中 <strong>{searchResults.length}</strong> 张
                      {matchedAlias && (
                        <span className="ml-2 rounded bg-[var(--bg-surface)] px-2 py-0.5 text-[11px]">
                          符合：{matchedAlias}
                        </span>
                      )}
                      {didYouMean && (
                        <button
                          type="button"
                          onClick={() => {
                            setGlobalQuery(didYouMean);
                            void runGlobalSearch(didYouMean);
                          }}
                          className="ml-2 underline"
                        >
                          你是不是想找：{didYouMean}？
                        </button>
                      )}
                    </div>
                    <div className="flex items-center gap-2">
                      {searchResults.length === 0 && (
                        <Link
                          href="/catalog/aliases"
                          className="inline-flex items-center gap-1 rounded bg-[var(--accent-primary)] px-2 py-0.5 text-white"
                        >
                          <Sparkles className="h-3 w-3" />+ 补入民间俗称
                        </Link>
                      )}
                      <button
                        type="button"
                        onClick={() => {
                          setGlobalQuery("");
                          setSearchResults(null);
                        }}
                        className="underline"
                      >
                        返回系列图鉴
                      </button>
                    </div>
                  </div>
                </div>
              )}

              {/* Level 1 + 2 + 3 Hierarchy Shell */}
              {searchResults === null && (
                <div className="space-y-3 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-4">
                  {/* Level 1: Clean Two-Group 8-Brand Capsules + Active Brand Languages */}
                  <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--border-subtle)] pb-3">
                    <div className="flex flex-wrap items-center gap-1.5 text-xs">
                      {BRAND_LANG_MATRIX.map((b) => {
                        const active = brand === b.gameCode;
                        return (
                          <button
                            key={b.gameCode}
                            type="button"
                            onClick={() => selectBrand(b.gameCode)}
                            className={`rounded-lg px-2.5 py-1 font-medium transition-colors ${
                              active
                                ? "bg-[var(--accent-primary)] text-white"
                                : "bg-[var(--bg-subtle)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                            }`}
                          >
                            {b.shortLabel}
                          </button>
                        );
                      })}
                    </div>

                    <div className="flex flex-wrap items-center gap-1.5 text-xs">
                      <span className="text-[11px] text-[var(--text-muted)]">语种：</span>
                      {activeBrandEntry.languages.map((l) => {
                        const active = lang === l.code;
                        return (
                          <button
                            key={`${activeBrandEntry.gameCode}-${l.code}`}
                            type="button"
                            onClick={() => setLang(l.code)}
                            className={`rounded-md px-2.5 py-1 font-medium transition-colors ${
                              active
                                ? "bg-[var(--text-primary)] text-[var(--bg-surface)]"
                                : "bg-[var(--bg-subtle)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                            }`}
                          >
                            {l.label}
                          </button>
                        );
                      })}
                      <button
                        type="button"
                        onClick={() => void loadSets(activeSetId)}
                        disabled={loadingSets}
                        className="ml-2 inline-flex items-center gap-1 text-xs text-[var(--text-muted)] hover:text-[var(--text-primary)]"
                      >
                        <RefreshCw className={`h-3.5 w-3.5 ${loadingSets ? "animate-spin" : ""}`} />
                        同步系列
                      </button>
                    </div>
                  </div>

                  {/* Level 2: Generation Era Strip + Fixed Category Filter */}
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex flex-1 items-center gap-1.5 overflow-x-auto pb-1">
                      <button
                        type="button"
                        onClick={() => setSelectedEra("")}
                        className={`shrink-0 rounded-full px-3 py-1 text-xs font-medium ${
                          selectedEra === ""
                            ? "bg-[var(--text-primary)] text-[var(--bg-surface)]"
                            : "bg-[var(--bg-subtle)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                        }`}
                      >
                        全部世代 ({sets.length})
                      </button>
                      {eras.map((e) => (
                        <button
                          key={e.id}
                          type="button"
                          onClick={() => setSelectedEra(e.id)}
                          className={`shrink-0 rounded-full px-3 py-1 text-xs font-medium ${
                            selectedEra === e.id
                              ? "bg-[var(--text-primary)] text-[var(--bg-surface)]"
                              : "bg-[var(--bg-subtle)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                          }`}
                        >
                          {e.label} ({e.count})
                        </button>
                      ))}
                    </div>
                    <div className="flex shrink-0 items-center gap-1 border-l border-[var(--border-subtle)] pl-2 text-xs">
                      {(
                        [
                          { k: "all", l: "全部分类" },
                          { k: "expansion", l: "补充包" },
                          { k: "deck", l: "牌组" },
                          { k: "promo", l: "特典" },
                        ] as const
                      ).map((cat) => (
                        <button
                          key={cat.k}
                          type="button"
                          onClick={() => setSelectedCategory(cat.k)}
                          className={`rounded-md px-2.5 py-1 text-xs font-medium ${
                            selectedCategory === cat.k
                              ? "bg-[var(--accent-soft)] text-[var(--accent-primary)]"
                              : "text-[var(--text-muted)] hover:bg-[var(--bg-subtle)]"
                          }`}
                        >
                          {cat.l}
                        </button>
                      ))}
                    </div>
                  </div>

                  {/* Level 3: Set Cover Horizontal Strip (w-44 on 4px grid, 2-line resilient titles) */}
                  <div className="flex items-stretch gap-3 overflow-x-auto pb-1 pt-0.5">
                    {visibleSets.length === 0 ? (
                      <div className="py-4 text-xs text-[var(--text-muted)]">
                        {loadingSets ? "正在加载系列..." : "当前品牌与语种筛选下暂无系列记录。"}
                      </div>
                    ) : (
                      visibleSets.map((s) => {
                        const selected = s.id === activeSetId;
                        const displayTitle =
                          uiLang === "en"
                            ? (s.nameEn ?? s.name)
                            : uiLang === "zh-CN"
                              ? (s.nameSc ?? s.nameTc ?? s.name)
                              : uiLang === "ja"
                                ? (s.nameJp ?? s.name)
                                : (s.nameTc ?? s.name);
                        const missingCover = !s.coverImageUrl;
                        return (
                          <div
                            key={s.id}
                            onClick={() => setActiveSetId(s.id)}
                            className={`group relative flex w-44 shrink-0 cursor-pointer flex-col rounded-xl border p-2.5 transition-all ${
                              selected
                                ? "border-[var(--accent-primary)] bg-[var(--accent-soft)]/50 ring-1 ring-[var(--accent-primary)]"
                                : "border-[var(--border-subtle)] bg-[var(--bg-canvas)] hover:border-[var(--border-strong)]"
                            }`}
                          >
                            <div className="relative flex h-28 w-full items-center justify-center overflow-hidden rounded-lg bg-[var(--bg-subtle)]">
                              <SetCoverArtwork
                                src={imgSrc(s.coverImageUrl)}
                                alt={displayTitle}
                                coverType={s.coverType}
                                setCode={s.code}
                                gameCode={s.gameCode}
                                langCode={s.langCode}
                                year={s.releaseYear}
                              />
                              {showOverlay && s.flagshipPriority > 0 && (
                                <span className="absolute left-1.5 top-1.5 rounded bg-amber-500 px-1.5 py-0.5 text-[9px] font-bold text-white">
                                  TOP {s.flagshipPriority}
                                </span>
                              )}
                              {showOverlay && missingCover && (
                                <span className="absolute right-1.5 top-1.5 rounded bg-rose-600 px-1.5 py-0.5 text-[9px] font-semibold text-white">
                                  缺封面
                                </span>
                              )}
                              {showOverlay && (s.lockedFields?.length ?? 0) > 0 && (
                                <span className="absolute bottom-1.5 left-1.5 rounded bg-black/75 px-1.5 py-0.5 text-[9px] text-amber-300">
                                  🔒 {s.lockedFields?.length}
                                </span>
                              )}
                              <button
                                type="button"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  setActiveSetId(s.id);
                                  openSetEditor(s);
                                }}
                                title="编辑系列与上传封面"
                                className="absolute bottom-1.5 right-1.5 rounded bg-black/75 p-1 text-white opacity-0 transition-opacity group-hover:opacity-100"
                              >
                                <Edit3 className="h-3 w-3" />
                              </button>
                            </div>
                            <div
                              className="mt-2 line-clamp-2 min-h-[32px] text-xs font-semibold leading-4"
                              title={displayTitle}
                              data-preserve-locale={preserveDataLocale}
                            >
                              {displayTitle}
                            </div>
                            <div className="mt-1 flex items-center justify-between text-[11px] text-[var(--text-muted)]">
                              <span className="truncate font-mono">{s.code}</span>
                              <span className="shrink-0">
                                {s.cardCount}卡{showOverlay ? ` · ${s.pricedCardCount}价` : ""}
                              </span>
                            </div>
                          </div>
                        );
                      })
                    )}
                  </div>
                </div>
              )}

              {/* Level 4: Card Grid Toolbar */}
              <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-4 py-2.5 text-xs">
                <div className="flex flex-wrap items-center gap-2">
                  {activeSet && searchResults === null && (
                    <>
                      <span className="font-semibold" data-preserve-locale={preserveDataLocale}>
                        {activeSet.code} ·{" "}
                        {uiLang === "en"
                          ? (activeSet.nameEn ?? activeSet.name)
                          : uiLang === "zh-CN"
                            ? (activeSet.nameSc ?? activeSet.nameTc ?? activeSet.name)
                            : uiLang === "ja"
                              ? (activeSet.nameJp ?? activeSet.name)
                              : (activeSet.nameTc ?? activeSet.name)}
                      </span>
                      <span className="text-[var(--text-muted)]">
                        第 {pageRangeStart}–{pageRangeEnd} 张 / 共 {activeTotalCount} 张
                      </span>
                      <button
                        type="button"
                        onClick={() => openSetEditor(activeSet)}
                        className="inline-flex items-center gap-1 rounded-md border border-[var(--border-strong)] px-2.5 py-1 text-xs hover:bg-[var(--bg-subtle)]"
                      >
                        <Edit3 className="h-3 w-3" />
                        编辑系列 / 换封面
                      </button>
                    </>
                  )}
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  <input
                    type="text"
                    value={inSetQuery}
                    onChange={(e) => setInSetQuery(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === "Enter" && (e.nativeEvent.isComposing || e.keyCode === 229)) {
                        e.preventDefault();
                      }
                    }}
                    placeholder="系列内搜卡名/卡号..."
                    className="w-40 rounded-lg border border-[var(--border-strong)] bg-[var(--bg-canvas)] px-2.5 py-1.5 text-xs outline-none focus:border-[var(--accent-primary)]"
                  />
                  <select
                    value={sortKey}
                    onChange={(e) => setSortKey(e.target.value as CatalogSortKey)}
                    className="rounded-lg border border-[var(--border-strong)] bg-[var(--bg-canvas)] px-2.5 py-1.5 text-xs outline-none"
                  >
                    <option value="price_desc">排序：价格高→低 (默认)</option>
                    <option value="price_asc">排序：价格低→高</option>
                    <option value="number">排序：卡号顺序</option>
                  </select>
                  <select
                    value={pageSize}
                    onChange={(e) => setPageSize(Number(e.target.value))}
                    aria-label="每页显示数量"
                    className="rounded-lg border border-[var(--border-strong)] bg-[var(--bg-canvas)] px-2.5 py-1.5 text-xs outline-none"
                  >
                    <option value={24}>每页 24 张</option>
                    <option value={36}>每页 36 张</option>
                    <option value={60}>每页 60 张</option>
                    <option value={120}>每页 120 张</option>
                  </select>
                  {activeSet && (
                    <a
                      href={`/api/admin/cards/export?set=${encodeURIComponent(activeSet.id)}`}
                      className="inline-flex items-center gap-1 rounded-lg border border-[var(--border-strong)] px-2.5 py-1.5 text-xs hover:bg-[var(--bg-subtle)]"
                    >
                      <Download className="h-3.5 w-3.5" />
                      导出 CSV
                    </a>
                  )}
                </div>
              </div>

              {/* Rarity Filter Chips */}
              {availableRarities.length > 0 && searchResults === null && (
                <div className="flex flex-wrap items-center gap-1.5 px-1 text-xs">
                  <span className="text-[var(--text-muted)]">罕贵度：</span>
                  {availableRarities.map((r) => {
                    const on = selectedRarities.includes(r);
                    return (
                      <button
                        key={r}
                        type="button"
                        onClick={() =>
                          setSelectedRarities((prev) =>
                            prev.includes(r) ? prev.filter((x) => x !== r) : [...prev, r],
                          )
                        }
                        className={`rounded-full px-2.5 py-0.5 text-xs font-medium ${
                          on
                            ? "bg-[var(--accent-primary)] text-white"
                            : "border border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                        }`}
                      >
                        {r}
                      </button>
                    );
                  })}
                  {selectedRarities.length > 0 && (
                    <button
                      type="button"
                      onClick={() => setSelectedRarities([])}
                      className="ml-1 text-[var(--accent-primary)] underline"
                    >
                      清空
                    </button>
                  )}
                </div>
              )}

              {/* Level 4 Content: App 390px Frame OR Web Grid OR Batch Table */}
              {viewMode === "table" ? (
                <div className="space-y-2 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-3">
                  {selectedCardIds.size > 0 && (
                    <div className="flex flex-wrap items-center gap-2 rounded-lg bg-[var(--accent-soft)] p-2 text-xs">
                      <span className="font-medium">已选 {selectedCardIds.size} 张：</span>
                      <input
                        type="text"
                        value={batchRarity}
                        onChange={(e) => setBatchRarity(e.target.value)}
                        placeholder="批量设罕贵度 (如 SAR)"
                        className="w-36 rounded border border-[var(--border-strong)] bg-[var(--bg-surface)] px-2 py-1"
                      />
                      <input
                        type="text"
                        value={batchCardType}
                        onChange={(e) => setBatchCardType(e.target.value)}
                        placeholder="批量设卡种 (如 Pokemon)"
                        className="w-40 rounded border border-[var(--border-strong)] bg-[var(--bg-surface)] px-2 py-1"
                      />
                      <button
                        type="button"
                        disabled={batchSaving}
                        onClick={() => void handleBatchUpdate()}
                        className="rounded bg-[var(--accent-primary)] px-3 py-1 font-medium text-white"
                      >
                        {batchSaving ? "保存中..." : "执行批量修改"}
                      </button>
                    </div>
                  )}
                  <div className="overflow-x-auto">
                    <table className="w-full text-left text-xs">
                      <thead className="border-b border-[var(--border-subtle)] text-[11px] text-[var(--text-muted)]">
                        <tr>
                          <th className="w-8 py-2">选</th>
                          <th className="py-2">卡图</th>
                          <th className="py-2">卡号 / 主键</th>
                          <th className="py-2">显示名称 ({uiLang})</th>
                          <th className="py-2">罕贵度 / 卡种</th>
                          <th className="py-2">PSA 10 / 裸卡</th>
                          <th className="py-2 text-right">操作</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-[var(--border-subtle)]">
                        {displayCards.map((c) => (
                          <tr key={c.canonicalId} className="hover:bg-[var(--bg-subtle)]/50">
                            <td className="py-1.5">
                              <input
                                type="checkbox"
                                checked={selectedCardIds.has(c.canonicalId)}
                                onChange={() =>
                                  setSelectedCardIds((prev) => {
                                    const next = new Set(prev);
                                    if (next.has(c.canonicalId)) next.delete(c.canonicalId);
                                    else next.add(c.canonicalId);
                                    return next;
                                  })
                                }
                              />
                            </td>
                            <td className="py-1.5">
                              <div className="h-11 w-8 overflow-hidden rounded border border-[var(--border-subtle)] bg-[var(--bg-subtle)]">
                                <CardArtwork
                                  src={imgSrc(c.imageUrl)}
                                  alt={c.namesByLocale[uiLang]}
                                  cardNumber={c.cardNumber}
                                  setCode={c.setCode}
                                  compact
                                />
                              </div>
                            </td>
                            <td className="py-1.5 font-mono text-[11px]">
                              <div className="font-semibold">{c.cardNumber}</div>
                              <div className="text-[10px] text-[var(--text-muted)]">{c.canonicalId}</div>
                            </td>
                            <td className="py-1.5 font-medium" data-preserve-locale={preserveDataLocale}>
                              {c.namesByLocale[uiLang]}
                            </td>
                            <td className="py-1.5 text-[11px]">
                              {c.rarity ?? "—"} / {c.cardType ?? "—"}
                            </td>
                            <td className="py-1.5 font-mono text-[11px]">
                              <div>
                                {c.gradedLabel ?? "PSA 10"}: {fmtHkd(c.gradedPriceHKD)}
                              </div>
                              <div className="text-[var(--text-muted)]">RAW: {fmtHkd(c.rawPriceHKD)}</div>
                            </td>
                            <td className="py-1.5 text-right">
                              <div className="inline-flex items-center gap-1.5">
                                <button
                                  type="button"
                                  onClick={() => openCardEditor(c)}
                                  className="rounded border border-[var(--border-strong)] px-2 py-0.5 text-[11px] hover:bg-[var(--bg-subtle)]"
                                >
                                  快编
                                </button>
                                <Link
                                  href={`/catalog/cards/${encodeURIComponent(c.canonicalId)}`}
                                  className="rounded bg-[var(--accent-soft)] px-2 py-0.5 text-[11px] text-[var(--accent-primary)]"
                                >
                                  详情
                                </Link>
                              </div>
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </div>
              ) : (
                <div
                  className={
                    viewMode === "app"
                      ? "mx-auto w-[390px] max-w-full rounded-[28px] border-[6px] border-zinc-800 bg-[var(--bg-surface)] p-3 shadow-lg dark:border-zinc-700"
                      : "rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-4"
                  }
                >
                  {viewMode === "app" && (
                    <div className="mb-2.5 flex items-center justify-between border-b border-[var(--border-subtle)] pb-2 text-[11px] text-[var(--text-muted)]">
                      <span>ARTFCT App 390×844 实时预览</span>
                      <span>{uiLang}</span>
                    </div>
                  )}

                  {loadingCards ? (
                    <div className="py-12 text-center text-xs text-[var(--text-muted)]">正在加载图鉴卡牌...</div>
                  ) : displayCards.length === 0 ? (
                    <div className="py-12 text-center text-xs text-[var(--text-muted)]">当前条件下暂无卡牌记录</div>
                  ) : (
                    <div
                      className={
                        viewMode === "app"
                          ? "grid grid-cols-3 gap-2"
                          : "grid grid-cols-2 gap-3 sm:grid-cols-3 md:grid-cols-4 xl:grid-cols-6"
                      }
                    >
                      {displayCards.map((c) => (
                        <div
                          key={c.canonicalId}
                          onClick={() => openCardEditor(c)}
                          className="group relative flex cursor-pointer flex-col rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-2 transition-all hover:border-[var(--accent-primary)]"
                        >
                          <div className="relative aspect-[5/7] w-full overflow-hidden rounded-lg bg-[var(--bg-subtle)]">
                            <CardArtwork
                              src={imgSrc(c.imageUrl)}
                              alt={c.namesByLocale[uiLang]}
                              cardNumber={c.cardNumber}
                              setCode={c.setCode}
                            />
                            {showOverlay && !c.imageUrl && (
                              <span className="absolute right-1 top-1 rounded bg-rose-600/90 px-1 py-0.5 text-[9px] font-semibold text-white">
                                缺图
                              </span>
                            )}
                            {showOverlay && (c.lockedFields?.length ?? 0) > 0 && (
                              <span className="absolute left-1 top-1 rounded bg-black/70 px-1 py-0.5 text-[9px] text-amber-300">
                                🔒
                              </span>
                            )}
                            <Link
                              href={`/catalog/cards/${encodeURIComponent(c.canonicalId)}`}
                              onClick={(e) => e.stopPropagation()}
                              title="进入单卡所见即所得详情工作台"
                              className="absolute right-1 top-1 rounded bg-black/70 p-1 text-white opacity-0 transition-opacity group-hover:opacity-100"
                            >
                              <ExternalLink className="h-3 w-3" />
                            </Link>
                          </div>
                          <div
                            className="mt-2 truncate text-xs font-semibold"
                            title={c.namesByLocale[uiLang]}
                            data-preserve-locale={preserveDataLocale}
                          >
                            {c.namesByLocale[uiLang]}
                          </div>
                          <div className="mt-0.5 flex items-center justify-between text-[11px] text-[var(--text-muted)]">
                            <span className="truncate font-mono">{c.cardNumber}</span>
                            {c.rarity && <span className="shrink-0 font-medium">{c.rarity}</span>}
                          </div>
                          <div className="mt-1.5 space-y-0.5 border-t border-[var(--border-subtle)] pt-1.5 text-[11px]">
                            <div className="flex items-center justify-between">
                              <span className="text-[var(--text-muted)]">{c.gradedLabel ?? "PSA 10"}</span>
                              <span className="font-mono font-semibold">{fmtHkd(c.gradedPriceHKD)}</span>
                            </div>
                            <div className="flex items-center justify-between">
                              <span className="text-[var(--text-muted)]">裸卡</span>
                              <span className="font-mono">{fmtHkd(c.rawPriceHKD)}</span>
                            </div>
                          </div>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              )}
            </>
          )}

          {/* Shared Pagination Bar (Cards & Sealed Boxes) */}
          {activeTotalCount > 0 && (
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-4 py-2.5 text-xs">
              <div className="text-[var(--text-muted)]">
                显示第 <strong className="text-[var(--text-primary)]">{pageRangeStart}–{pageRangeEnd}</strong>{" "}
                {catalogDomain === "sealed" ? "款" : "张"}，共{" "}
                <strong className="text-[var(--text-primary)]">{activeTotalCount}</strong>{" "}
                {catalogDomain === "sealed" ? "款" : "张"} · 第{" "}
                <strong className="text-[var(--text-primary)]">{safePage}</strong> / {totalPages} 页
              </div>
              <div className="flex flex-wrap items-center gap-1">
                <button
                  type="button"
                  disabled={safePage <= 1 || loadingCards || loadingSealed}
                  onClick={() => setActivePage(1)}
                  className="rounded-md border border-[var(--border-strong)] px-2.5 py-1 text-[11px] hover:bg-[var(--bg-subtle)] disabled:cursor-not-allowed disabled:opacity-40"
                >
                  首页
                </button>
                <button
                  type="button"
                  disabled={safePage <= 1 || loadingCards || loadingSealed}
                  onClick={() => setActivePage((p) => Math.max(1, p - 1))}
                  className="inline-flex items-center gap-0.5 rounded-md border border-[var(--border-strong)] px-2.5 py-1 text-[11px] hover:bg-[var(--bg-subtle)] disabled:cursor-not-allowed disabled:opacity-40"
                >
                  <ChevronLeft className="h-3.5 w-3.5" />
                  上一页
                </button>
                {pageNumbers.map((item, idx) =>
                  item === "ellipsis" ? (
                    <span key={`e-${idx}`} className="px-1.5 text-[var(--text-muted)]">
                      …
                    </span>
                  ) : (
                    <button
                      key={item}
                      type="button"
                      disabled={loadingCards || loadingSealed}
                      onClick={() => setActivePage(item)}
                      className={`min-w-[28px] rounded-md px-2 py-1 text-[11px] font-medium ${
                        item === safePage
                          ? "bg-[var(--accent-primary)] text-white"
                          : "border border-[var(--border-subtle)] bg-[var(--bg-canvas)] hover:bg-[var(--bg-subtle)]"
                      }`}
                    >
                      {item}
                    </button>
                  ),
                )}
                <button
                  type="button"
                  disabled={safePage >= totalPages || loadingCards || loadingSealed}
                  onClick={() => setActivePage((p) => Math.min(totalPages, p + 1))}
                  className="inline-flex items-center gap-0.5 rounded-md border border-[var(--border-strong)] px-2.5 py-1 text-[11px] hover:bg-[var(--bg-subtle)] disabled:cursor-not-allowed disabled:opacity-40"
                >
                  下一页
                  <ChevronRight className="h-3.5 w-3.5" />
                </button>
                <button
                  type="button"
                  disabled={safePage >= totalPages || loadingCards || loadingSealed}
                  onClick={() => setActivePage(totalPages)}
                  className="rounded-md border border-[var(--border-strong)] px-2.5 py-1 text-[11px] hover:bg-[var(--bg-subtle)] disabled:cursor-not-allowed disabled:opacity-40"
                >
                  末页
                </button>
              </div>
            </div>
          )}
        </div>

        {/* Right Instant Editor Drawer (Set / Card / Sealed Box) */}
        {drawerMode !== "none" && (
          <aside className="flex w-80 shrink-0 flex-col overflow-y-auto rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-4">
            <div className="flex items-center justify-between border-b border-[var(--border-subtle)] pb-2.5">
              <div className="truncate text-sm font-semibold">
                {drawerMode === "set"
                  ? `编辑系列 · ${editingSet?.code}`
                  : drawerMode === "sealed"
                    ? `编辑卡盒 · ${editingSealed?.setCode}`
                    : `快编卡牌 · ${editingCard?.cardNumber}`}
              </div>
              <button
                type="button"
                onClick={() => setDrawerMode("none")}
                className="rounded p-1 text-[var(--text-muted)] hover:bg-[var(--bg-subtle)]"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            {drawerMode === "set" && editingSet && (
              <div className="mt-3 space-y-3 text-xs">
                <div className="rounded-lg border border-dashed border-[var(--border-strong)] bg-[var(--bg-subtle)] p-3 text-center">
                  <div className="mx-auto mb-2 h-28 w-40 overflow-hidden rounded-md border border-[var(--border-subtle)] bg-[var(--bg-surface)]">
                    <SetCoverArtwork
                      src={imgSrc(editingSet.coverImageUrl)}
                      alt={editingSet.name}
                      coverType={editingSet.coverType}
                      setCode={editingSet.code}
                      gameCode={editingSet.gameCode}
                      langCode={editingSet.langCode}
                      year={editingSet.releaseYear}
                    />
                  </div>
                  <label className="inline-flex cursor-pointer items-center gap-1.5 rounded-md bg-[var(--accent-primary)] px-3 py-1.5 text-xs font-medium text-white hover:bg-[var(--accent-primary-hover)]">
                    <ImagePlus className="h-3.5 w-3.5" />
                    <span>{uploading ? "转 WebP 上传中..." : "上传/替换系列封面"}</span>
                    <input
                      type="file"
                      accept="image/png,image/jpeg,image/webp"
                      className="hidden"
                      disabled={uploading}
                      onChange={(e) => {
                        const f = e.target.files?.[0];
                        if (f) void handleUploadImage(f, "set_cover", editingSet.id);
                      }}
                    />
                  </label>
                  <p className="mt-1 text-[10px] text-[var(--text-muted)]">
                    自动转 WebP 写 OSS、归档旧图并锁定 cover_image_path
                  </p>
                </div>

                <div>
                  <label className="mb-1 block text-[11px] text-[var(--text-muted)]">繁中显示名 (set_name_tc)</label>
                  <input
                    value={setForm.set_name_tc}
                    onChange={(e) => setSetForm((f) => ({ ...f, set_name_tc: e.target.value }))}
                    className="w-full rounded-lg border border-[var(--border-strong)] bg-[var(--bg-canvas)] px-2.5 py-1.5"
                  />
                </div>
                <div>
                  <label className="mb-1 block text-[11px] text-[var(--text-muted)]">主名称 (set_name_primary)</label>
                  <input
                    value={setForm.set_name_primary}
                    onChange={(e) => setSetForm((f) => ({ ...f, set_name_primary: e.target.value }))}
                    className="w-full rounded-lg border border-[var(--border-strong)] bg-[var(--bg-canvas)] px-2.5 py-1.5"
                  />
                </div>
                <div className="grid grid-cols-2 gap-2">
                  <div>
                    <label className="mb-1 block text-[11px] text-[var(--text-muted)]">发行分类</label>
                    <select
                      value={setForm.release_group}
                      onChange={(e) => setSetForm((f) => ({ ...f, release_group: e.target.value }))}
                      className="w-full rounded-lg border border-[var(--border-strong)] bg-[var(--bg-canvas)] px-2 py-1.5"
                    >
                      <option value="expansion">expansion (补充包)</option>
                      <option value="special">special (特辑→补充包)</option>
                      <option value="deck">deck (牌组)</option>
                      <option value="promo">promo (特典)</option>
                    </select>
                  </div>
                  <div>
                    <label className="mb-1 block text-[11px] text-[var(--text-muted)]">旗舰置顶权重</label>
                    <input
                      type="number"
                      value={setForm.flagship_priority}
                      onChange={(e) => setSetForm((f) => ({ ...f, flagship_priority: Number(e.target.value) }))}
                      className="w-full rounded-lg border border-[var(--border-strong)] bg-[var(--bg-canvas)] px-2.5 py-1.5"
                    />
                  </div>
                </div>
                <div>
                  <label className="mb-1 block text-[11px] text-[var(--text-muted)]">封面裁切类型 (cover_type)</label>
                  <select
                    value={setForm.cover_type}
                    onChange={(e) => setSetForm((f) => ({ ...f, cover_type: e.target.value }))}
                    className="w-full rounded-lg border border-[var(--border-strong)] bg-[var(--bg-canvas)] px-2 py-1.5"
                  >
                    <option value="pack">pack（官方卡包/外盒封绘）</option>
                    <option value="card-art">card-art（仅限特典单卡兜底）</option>
                  </select>
                </div>

                {(editingSet.lockedFields?.length ?? 0) > 0 && (
                  <div className="rounded-lg bg-amber-500/10 p-2 text-[11px] text-amber-700 dark:text-amber-300">
                    <div className="flex items-center gap-1 font-medium">
                      <Lock className="h-3 w-3" /> 已锁定字段（增量同步保护）
                    </div>
                    <div className="mt-1 font-mono">{editingSet.lockedFields?.join(", ")}</div>
                  </div>
                )}

                <button
                  type="button"
                  disabled={saving}
                  onClick={() => void saveSetEdit()}
                  className="w-full rounded-lg bg-[var(--accent-primary)] py-2 text-xs font-medium text-white hover:bg-[var(--accent-primary-hover)] disabled:opacity-50"
                >
                  {saving ? "保存中..." : "保存并即时刷新预览"}
                </button>
              </div>
            )}

            {drawerMode === "card" && editingCard && (
              <div className="mt-3 space-y-3 text-xs">
                <div className="flex items-center justify-between">
                  <span className="truncate font-mono text-[11px] text-[var(--text-muted)]">
                    {editingCard.canonicalId}
                  </span>
                  <Link
                    href={`/catalog/cards/${encodeURIComponent(editingCard.canonicalId)}`}
                    className="inline-flex shrink-0 items-center gap-1 font-medium text-[var(--accent-primary)] hover:underline"
                  >
                    单卡详情页 <ExternalLink className="h-3 w-3" />
                  </Link>
                </div>

                <div className="rounded-lg border border-dashed border-[var(--border-strong)] bg-[var(--bg-subtle)] p-2.5 text-center">
                  <div className="mx-auto mb-2 aspect-[5/7] h-36 overflow-hidden rounded-md border border-[var(--border-subtle)] bg-[var(--bg-surface)]">
                    <CardArtwork
                      src={imgSrc(editingCard.imageUrl)}
                      alt={editingCard.namesByLocale[uiLang]}
                      cardNumber={editingCard.cardNumber}
                      setCode={editingCard.setCode}
                    />
                  </div>
                  <label className="inline-flex cursor-pointer items-center gap-1.5 rounded-md bg-[var(--accent-primary)] px-3 py-1 text-xs font-medium text-white">
                    <ImagePlus className="h-3.5 w-3.5" />
                    <span>{uploading ? "上传转码中..." : "替换卡图 (WebP)"}</span>
                    <input
                      type="file"
                      accept="image/png,image/jpeg,image/webp"
                      className="hidden"
                      disabled={uploading}
                      onChange={(e) => {
                        const f = e.target.files?.[0];
                        if (f) void handleUploadImage(f, "card", editingCard.canonicalId);
                      }}
                    />
                  </label>
                </div>

                {[
                  { k: "name_tc" as const, l: "繁中卡名 (name_tc)" },
                  { k: "name_sc" as const, l: "简中卡名 (name_sc)" },
                  { k: "name_jp" as const, l: "日文卡名 (name_jp)" },
                  { k: "name_en" as const, l: "英文卡名 (name_en)" },
                ].map((f) => (
                  <div key={f.k}>
                    <label className="mb-1 block text-[11px] text-[var(--text-muted)]">{f.l}</label>
                    <input
                      value={cardForm[f.k]}
                      onChange={(e) => setCardForm((prev) => ({ ...prev, [f.k]: e.target.value }))}
                      className="w-full rounded-lg border border-[var(--border-strong)] bg-[var(--bg-canvas)] px-2.5 py-1.5"
                    />
                  </div>
                ))}

                <div className="grid grid-cols-2 gap-2">
                  <div>
                    <label className="mb-1 block text-[11px] text-[var(--text-muted)]">罕贵度</label>
                    <input
                      value={cardForm.rarity}
                      onChange={(e) => setCardForm((prev) => ({ ...prev, rarity: e.target.value }))}
                      className="w-full rounded-lg border border-[var(--border-strong)] bg-[var(--bg-canvas)] px-2.5 py-1.5"
                    />
                  </div>
                  <div>
                    <label className="mb-1 block text-[11px] text-[var(--text-muted)]">卡种 (card_type)</label>
                    <input
                      value={cardForm.card_type}
                      onChange={(e) => setCardForm((prev) => ({ ...prev, card_type: e.target.value }))}
                      placeholder="Pokemon / Trainer"
                      className="w-full rounded-lg border border-[var(--border-strong)] bg-[var(--bg-canvas)] px-2.5 py-1.5"
                    />
                  </div>
                </div>

                <div>
                  <label className="mb-1 block text-[11px] text-[var(--text-muted)]">插画师</label>
                  <input
                    value={cardForm.illustrator}
                    onChange={(e) => setCardForm((prev) => ({ ...prev, illustrator: e.target.value }))}
                    className="w-full rounded-lg border border-[var(--border-strong)] bg-[var(--bg-canvas)] px-2.5 py-1.5"
                  />
                </div>

                <button
                  type="button"
                  disabled={saving}
                  onClick={() => void saveCardEdit()}
                  className="w-full rounded-lg bg-[var(--accent-primary)] py-2 text-xs font-medium text-white hover:bg-[var(--accent-primary-hover)] disabled:opacity-50"
                >
                  {saving ? "保存中..." : "保存并即时刷新图鉴"}
                </button>
              </div>
            )}

            {drawerMode === "sealed" && editingSealed && (
              <div className="mt-3 space-y-3 text-xs">
                <div className="truncate font-mono text-[11px] text-[var(--text-muted)]">
                  {editingSealed.sealedCanonicalId}
                </div>

                <div className="rounded-lg border border-dashed border-[var(--border-strong)] bg-[var(--bg-subtle)] p-3 text-center">
                  <div className="mx-auto mb-2 h-28 w-40 overflow-hidden rounded-md border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-1">
                    <SetCoverArtwork
                      src={imgSrc(editingSealed.imageUrl)}
                      alt={editingSealed.name}
                      coverType="pack"
                      setCode={editingSealed.setCode}
                      gameCode={editingSealed.gameCode}
                      langCode={editingSealed.langCode}
                      year={editingSealed.releaseYear}
                    />
                  </div>
                  <label className="inline-flex cursor-pointer items-center gap-1.5 rounded-md bg-[var(--accent-primary)] px-3 py-1.5 text-xs font-medium text-white hover:bg-[var(--accent-primary-hover)]">
                    <ImagePlus className="h-3.5 w-3.5" />
                    <span>{uploading ? "转 WebP 上传中..." : "上传/替换外盒图 (WebP)"}</span>
                    <input
                      type="file"
                      accept="image/png,image/jpeg,image/webp"
                      className="hidden"
                      disabled={uploading}
                      onChange={(e) => {
                        const f = e.target.files?.[0];
                        if (f) void handleUploadImage(f, "sealed_cover", editingSealed.sealedCanonicalId);
                      }}
                    />
                  </label>
                  <p className="mt-1 text-[10px] text-[var(--text-muted)]">
                    仅限原封外盒或纪念礼盒实拍/官图，严禁以盒内单卡代替
                  </p>
                </div>

                <div>
                  <label className="mb-1 block text-[11px] text-[var(--text-muted)]">繁中名称 (name_tc)</label>
                  <input
                    value={sealedForm.name_tc}
                    onChange={(e) => setSealedForm((f) => ({ ...f, name_tc: e.target.value }))}
                    className="w-full rounded-lg border border-[var(--border-strong)] bg-[var(--bg-canvas)] px-2.5 py-1.5"
                  />
                </div>
                <div>
                  <label className="mb-1 block text-[11px] text-[var(--text-muted)]">简中名称 (name_sc)</label>
                  <input
                    value={sealedForm.name_sc}
                    onChange={(e) => setSealedForm((f) => ({ ...f, name_sc: e.target.value }))}
                    className="w-full rounded-lg border border-[var(--border-strong)] bg-[var(--bg-canvas)] px-2.5 py-1.5"
                  />
                </div>
                <div>
                  <label className="mb-1 block text-[11px] text-[var(--text-muted)]">英文名称 (name_en)</label>
                  <input
                    value={sealedForm.name_en}
                    onChange={(e) => setSealedForm((f) => ({ ...f, name_en: e.target.value }))}
                    className="w-full rounded-lg border border-[var(--border-strong)] bg-[var(--bg-canvas)] px-2.5 py-1.5"
                  />
                </div>

                <div className="grid grid-cols-2 gap-2">
                  <div>
                    <label className="mb-1 block text-[11px] text-[var(--text-muted)]">盒种分类</label>
                    <select
                      value={sealedForm.product_category}
                      onChange={(e) =>
                        setSealedForm((f) => ({
                          ...f,
                          product_category: e.target.value as V1SealedProductItem["productCategory"],
                        }))
                      }
                      className="w-full rounded-lg border border-[var(--border-strong)] bg-[var(--bg-canvas)] px-2 py-1.5"
                    >
                      {SEALED_CATEGORY_OPTIONS.filter((o) => o.code !== "").map((o) => (
                        <option key={o.code} value={o.code}>
                          {o.label}
                        </option>
                      ))}
                    </select>
                  </div>
                  <div>
                    <label className="mb-1 block text-[11px] text-[var(--text-muted)]">封装标准</label>
                    <select
                      value={sealedForm.shrink_wrap_standard}
                      onChange={(e) => setSealedForm((f) => ({ ...f, shrink_wrap_standard: e.target.value }))}
                      className="w-full rounded-lg border border-[var(--border-strong)] bg-[var(--bg-canvas)] px-2 py-1.5"
                    >
                      {Object.entries(SHRINK_WRAP_LABELS).map(([k, v]) => (
                        <option key={k} value={k}>
                          {v}
                        </option>
                      ))}
                    </select>
                  </div>
                </div>

                <div className="grid grid-cols-3 gap-2">
                  <div>
                    <label className="mb-1 block text-[11px] text-[var(--text-muted)]">系列码</label>
                    <input
                      value={sealedForm.set_code}
                      onChange={(e) => setSealedForm((f) => ({ ...f, set_code: e.target.value }))}
                      className="w-full rounded-lg border border-[var(--border-strong)] bg-[var(--bg-canvas)] px-2 py-1.5 font-mono"
                    />
                  </div>
                  <div>
                    <label className="mb-1 block text-[11px] text-[var(--text-muted)]">内含包数</label>
                    <input
                      type="number"
                      value={sealedForm.packs_count}
                      onChange={(e) => setSealedForm((f) => ({ ...f, packs_count: e.target.value }))}
                      className="w-full rounded-lg border border-[var(--border-strong)] bg-[var(--bg-canvas)] px-2 py-1.5 font-mono"
                    />
                  </div>
                  <div>
                    <label className="mb-1 block text-[11px] text-[var(--text-muted)]">特典卡数</label>
                    <input
                      type="number"
                      value={sealedForm.promo_cards_count}
                      onChange={(e) => setSealedForm((f) => ({ ...f, promo_cards_count: e.target.value }))}
                      className="w-full rounded-lg border border-[var(--border-strong)] bg-[var(--bg-canvas)] px-2 py-1.5 font-mono"
                    />
                  </div>
                </div>

                {editingSealed.barcodes.length > 0 && (
                  <div className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-2.5">
                    <div className="text-[11px] font-medium text-[var(--text-muted)]">已登记 JAN / UPC 条码</div>
                    <div className="mt-1 flex flex-wrap gap-1 font-mono text-[11px]">
                      {editingSealed.barcodes.map((bc) => (
                        <span key={bc} className="rounded bg-[var(--bg-subtle)] px-1.5 py-0.5">
                          {bc}
                        </span>
                      ))}
                    </div>
                  </div>
                )}

                {editingSealed.contents.length > 0 && (
                  <div className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-2.5">
                    <div className="mb-1.5 text-[11px] font-medium text-[var(--text-muted)]">
                      盒内内容物明细（{editingSealed.contents.length} 项）
                    </div>
                    <div className="space-y-1.5">
                      {editingSealed.contents.map((ct) => (
                        <div
                          key={ct.contentId}
                          className="flex items-center justify-between gap-2 rounded bg-[var(--bg-subtle)] px-2 py-1 text-[11px]"
                        >
                          <div className="min-w-0 truncate">
                            <span className="font-medium">{ct.label}</span>
                            <span className="ml-1 font-mono text-[10px] text-[var(--text-muted)]">
                              ×{ct.quantity}
                            </span>
                          </div>
                          {ct.cardCanonicalId && (
                            <Link
                              href={`/catalog/cards/${encodeURIComponent(ct.cardCanonicalId)}`}
                              className="shrink-0 text-[10px] font-medium text-[var(--accent-primary)] hover:underline"
                            >
                              查看单卡 →
                            </Link>
                          )}
                        </div>
                      ))}
                    </div>
                  </div>
                )}

                {(editingSealed.lockedFields?.length ?? 0) > 0 && (
                  <div className="rounded-lg bg-amber-500/10 p-2 text-[11px] text-amber-700 dark:text-amber-300">
                    <div className="flex items-center gap-1 font-medium">
                      <Lock className="h-3 w-3" /> 已锁定字段
                    </div>
                    <div className="mt-1 font-mono">{editingSealed.lockedFields?.join(", ")}</div>
                  </div>
                )}

                <button
                  type="button"
                  disabled={saving}
                  onClick={() => void saveSealedEdit()}
                  className="w-full rounded-lg bg-[var(--accent-primary)] py-2 text-xs font-medium text-white hover:bg-[var(--accent-primary-hover)] disabled:opacity-50"
                >
                  {saving ? "保存中..." : "保存并即时刷新卡盒专库"}
                </button>
              </div>
            )}
          </aside>
        )}
      </div>
    </div>
  );
}
