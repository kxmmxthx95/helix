import JsBarcode from "jsbarcode";
import { fromThaiLayout } from "@/lib/scanText";
import { lazy, memo, Suspense, useCallback, useEffect, useRef, useState } from "react";
import { FiSidebar } from "react-icons/fi";
import { createPortal } from "react-dom";
import { useNavigate } from "react-router-dom";
import { useAuth } from "@/auth/AuthProvider";
import { AlertTriangle, HomeIcon, BarChartIcon, BarcodeIcon, CartIcon, CheckmarkCircleIcon, CoinIcon, DesktopIcon, ListIcon, LogOut, Moon, Monitor, Search, Sun } from "@/components/icons";
import { Modal } from "@/components/Modal";
import { useToast } from "@/components/Toast";
import { useTheme } from "@/components/ThemeProvider";
import { Avatar, Button, Field, Input, PageSpinner, Spinner } from "@/components/ui";
import {
  posLookup,
  posStudentByCode,
  useOnline,
  productImageUrl,
  usePosMyToday,
  usePosProducts,
  usePosStudentTopups,
  usePosSale,
  usePosSaleItems,
  usePosTopupCash,
  usePosVoid,
  useStudentSearch,
  useTerminals,
} from "@/hooks/useCardTopup";
import { avatarUrl, studentAvatarUrl } from "@/hooks/useAvatar";
import { isCashierOnly } from "@/lib/roles";
import { useRoleSubtitle } from "@/hooks/useProfiles";
import { addToCart, cartTotal, categoryOf, isProductCode, setQty, type CartLine } from "@/lib/posCart";
import { parseAmount, SALE_MAX, SALE_MIN, TOPUP_MAX, TOPUP_MIN, TX_TYPE_LABEL } from "@/lib/cardTopup";
import { profileFullName, type PosProduct, type PosStudent } from "@/lib/database.types";
import { formatBaht } from "@/lib/tuition";
import { useBackLock, useWakeLock } from "@/hooks/usePosDevice";
import { buzz, tick } from "@/lib/sound";
import { cn } from "@/lib/utils";
const TerminalsTab = lazy(() => import("@/routes/CardTopupAdmin").then((m) => ({ default: m.TerminalsTab })));
const ProductsTab = lazy(() => import("@/routes/CardTopupProducts").then((m) => ({ default: m.ProductsTab })));
const ReportTab = lazy(() => import("@/routes/CardTopupReport").then((m) => ({ default: m.ReportTab })));
const SlipsTab = lazy(() => import("@/routes/CardTopupSlips").then((m) => ({ default: m.SlipsTab })));
const SalesHistoryTab = lazy(() => import("@/routes/CardTopupSales").then((m) => ({ default: m.SalesHistoryTab })));
const VoidTopupTab = lazy(() => import("@/routes/CardTopupVoid").then((m) => ({ default: m.VoidTopupTab })));

const errMsg = (e: unknown) => (e instanceof Error ? e.message : "ทำรายการไม่สำเร็จ");

const VIEWS = [
  { key: "sale", label: "ขายสินค้า", icon: CartIcon },
  { key: "topup", label: "เติมเงิน", icon: CoinIcon },
  { key: "slips", label: "อนุมัติสลิป", icon: CheckmarkCircleIcon },
  { key: "sales", label: "ประวัติการขาย", icon: ListIcon },
  { key: "void", label: "ยกเลิกรายการ", icon: AlertTriangle },
  { key: "report", label: "รายงาน", icon: BarChartIcon },
  { key: "products", label: "สินค้า", icon: BarcodeIcon },
  { key: "terminals", label: "อุปกรณ์", icon: DesktopIcon },
] as const;
type View = (typeof VIEWS)[number]["key"];
/** Cashiers get these two in the sidebar; the rest are org-wide only. */
const isCounterView = (k: View) => k === "sale" || k === "topup";

type Done = { kind: "sale" | "topup"; amount: number; balance: number };

/** Code128 text; not a `qr_` token and not a student code, so it only exists to be scanned in ScannerTest. */
const TEST_CODE = "HELIX-SCANNER-TEST";
const KEYS = ["1", "2", "3", "4", "5", "6", "7", "8", "9", "C", "0", "⌫"] as const;

/** ขาย — full-screen point of sale: swipe a card, key in an amount, charge. Online only: nothing is queued if the request fails. */
export function PosTab({ orgWide }: { orgWide: boolean }) {
  const toast = useToast();
  const online = useOnline();
  const { profile, signOut } = useAuth();
  const navigate = useNavigate();
  const { data: terminals = [], isLoading: terminalsLoading } = useTerminals();
  // org-wide only: the other card-top-up tabs live in a sidebar (collapsible like the portal's; a drawer below lg).
  const [view, setView] = useState<View>("sale");
  const onSale = isCounterView(view);
  const { preference, cycle } = useTheme();
  const roleSubtitle = useRoleSubtitle(profile?.id, profile?.roles ?? []);
  // Tablet-first: the menu is a drawer at every width, opened from the labelled "เมนู" button in the top bar.
  const [drawer, setDrawer] = useState(false);
  const sidebarOpen = drawer;
  const toggleSidebar = () => setDrawer((v) => !v);
  const [student, setStudent] = useState<(PosStudent & { card_uid?: string }) | null>(null);
  const [done, setDone] = useState<Done | null>(null);
  const [looking, setLooking] = useState(false);
  // One always-focused capture input takes the card reader's keystrokes AND typed digits: a swipe
  // starts with % or ; and ends in Enter, a short digits-only entry is the amount.
  const [entry, setEntry] = useState("");
  // Cash top-up: keypad amount in the right panel -> confirm popup.
  const mode: "sale" | "topup" = view === "topup" ? "topup" : "sale";
  const [topupAmount, setTopupAmount] = useState("");
  const [confirmOpen, setConfirmOpen] = useState(false);
  const topupKey = useRef(crypto.randomUUID());
  const topup = usePosTopupCash();
  useWakeLock();
  useBackLock();
  const [todayOpen, setTodayOpen] = useState(false);
  const [leaveOpen, setLeaveOpen] = useState(false);
  const [codeOpen, setCodeOpen] = useState(false);
  const [historyOpen, setHistoryOpen] = useState(false);
  // Sale confirm popup: "tap the card" until a student with a card is on screen, then the student + amount to confirm.
  const [payOpen, setPayOpen] = useState(false);
  // Big sale on a student who set a PIN: the server answers "pin_required" / "bad" / "locked" instead of charging.
  type PinGate = { status: "pin_required" | "bad" | "locked"; attemptsLeft?: number; until?: string };
  const [pinGate, setPinGate] = useState<PinGate | null>(null);
  const [pinDigits, setPinDigits] = useState("");
  const [testOpen, setTestOpen] = useState(false);
  const [rfidTestOpen, setRfidTestOpen] = useState(false);
  const [code, setCode] = useState("");
  // Sale on screen: scanned / tapped products (cart) or an on-screen keypad amount (keyed) — the cart wins when both exist.
  const [cart, setCart] = useState<CartLine[]>([]);
  const [keyed, setKeyed] = useState("");
  const [category, setCategory] = useState<string | null>(null);
  const { data: allProducts = [], isLoading: productsLoading, error: productsError } = usePosProducts();
  const products = allProducts.filter((p) => p.active);
  const capture = useRef<HTMLInputElement>(null);
  // Idempotency key for the sale on screen: a retry after a lost response reuses it, so the server never charges twice.
  const saleKey = useRef(crypto.randomUUID());
  const sale = usePosSale();
  const saleItems = usePosSaleItems();

  // The terminal is the signed-in account's own (set up by an admin); an admin signed in directly has none and sells without one.
  const terminal = terminals.find((t) => t.profile_id === profile?.id) ?? null;

  useEffect(() => {
    document.documentElement.classList.add("pos-large");
    return () => document.documentElement.classList.remove("pos-large");
  }, []);

  const modalOpen = confirmOpen || todayOpen || codeOpen || testOpen || rfidTestOpen || historyOpen;
  useEffect(() => {
    if (onSale && !terminalsLoading && !modalOpen) capture.current?.focus();
  }, [terminalsLoading, onSale, modalOpen, student, done, looking]); // looking: a disabled input drops focus, so re-take it when the lookup ends (also after a failed one)

  // The "done" screen clears itself so the next customer starts from a clean idle state.
  useEffect(() => {
    if (!done) return;
    const t = window.setTimeout(() => setDone(null), 8000);
    return () => window.clearTimeout(t);
  }, [done]);

  // Leaving the student screen drops the half-typed top-up amount.
  useEffect(() => {
    if (!student) setTopupAmount("");
  }, [student]);

  async function lookup({ card_uid, student_id }: { card_uid?: string; student_id?: string }) {
    if (looking || paying || topup.isPending) return;
    setLooking(true);
    setStudent(null);
    setPinGate(null);
    setPinDigits("");
    if (student) setTopupAmount("");
    setDone(null);
    setEntry("");
    saleKey.current = crypto.randomUUID();
    topupKey.current = crypto.randomUUID();
    try {
      const result = await posLookup({ card_uid, student_id });
      setStudent({ ...result, card_uid });
    } catch (e) {
      if (!card_uid || card_uid.startsWith("qr_")) return toast(errMsg(e), "error");
      // A bare reader UID may also be a student code. Code matches can only top up.
      try {
        const id = await posStudentByCode(card_uid);
        setStudent({ ...(await posLookup({ student_id: id })), card_uid: undefined });
      } catch {
        toast("ไม่พบบัตรหรือรหัสนักเรียนนี้", "error");
      }
    } finally {
      setLooking(false);
    }
  }

  const price = cart.length ? cartTotal(cart) : parseAmount(keyed, SALE_MIN, SALE_MAX);
  const priceOk = price !== null && price >= SALE_MIN && price <= SALE_MAX;
  const canSell = !!student?.card_uid && student.card_status === "active";
  const over =
    price !== null && !!student && (price > student.balance || (student.daily_limit !== null && student.spent_today + price > student.daily_limit));
  const paymentVisible = mode === "sale" && (payOpen || !!student);
  const paying = sale.isPending || saleItems.isPending;

  // A changed cart is a new intent, so it gets a new idempotency key.
  // Stable identity so the memoised ProductGrid does not re-render on every keypad press.
  const pickProduct = useCallback((pr: PosProduct) => {
    buzz();
    saleKey.current = crypto.randomUUID();
    setCart((c) => addToCart(c, pr));
    setKeyed("");
    setDone(null);
  }, []);
  function editCart(next: CartLine[]) {
    saleKey.current = crypto.randomUUID();
    setCart(next);
    setKeyed("");
    setDone(null);
  }
  function addByCode(raw: string) {
    const p = products.find((x) => x.code === raw.trim().toUpperCase());
    if (!p) return toast("ไม่พบสินค้านี้ หรือปิดขายแล้ว", "error");
    editCart(addToCart(cart, p));
  }

  useEffect(() => {
    if (!student) (setPinGate(null), setPinDigits(""));
  }, [student]);

  async function charge(pin?: string) {
    if (paying || looking || !student?.card_uid || !canSell || !priceOk || over) return;
    const card_uid = student.card_uid;
    const common = { card_uid, terminal_id: terminal?.id ?? null, client_tx_id: saleKey.current, pin };
    try {
      const r = cart.length
        ? await saleItems.mutateAsync({ ...common, items: cart.map((l) => ({ product_id: l.product.id, qty: l.qty, price: l.product.price })) })
        : await sale.mutateAsync({ ...common, amount: price! });
      if (!r.ok) {
        // Nothing was charged; the same sale key stays valid for the retry with the PIN.
        setPinDigits("");
        return setPinGate({ status: r.status, attemptsLeft: "attempts_left" in r ? r.attempts_left : undefined, until: "locked_until" in r ? r.locked_until : undefined });
      }
      saleKey.current = crypto.randomUUID();
      setPinGate(null);
      setDone({ kind: "sale", amount: r.amount, balance: r.balance });
      setStudent(null);
      setEntry("");
      setCart([]);
      setKeyed("");
      setPayOpen(false);
    } catch (e) {
      toast(errMsg(e), "error");
    }
  }

  function pinPress(k: (typeof KEYS)[number]) {
    if (paying || pinGate?.status === "locked") return;
    tick(k === "C" || k === "⌫" ? 700 : 1000);
    buzz();
    if (k === "C") return setPinDigits("");
    if (k === "⌫") return setPinDigits((p) => p.slice(0, -1));
    if (pinDigits.length >= 4) return;
    const next = pinDigits + k;
    setPinDigits(next);
    if (next.length === 4) void charge(next);
  }

  const topupValue = parseAmount(topupAmount, TOPUP_MIN, TOPUP_MAX);
  function openTopup() {
    setView("topup");
  }
  async function confirmTopup() {
    if (!student || topupValue === null) return;
    try {
      const r = await topup.mutateAsync({
        card_uid: student.card_uid,
        student_id: student.card_uid ? undefined : student.student_id,
        amount: topupValue,
        terminal_id: terminal?.id ?? null,
        client_tx_id: topupKey.current,
      });
      topupKey.current = crypto.randomUUID();
      setConfirmOpen(false);
      setTopupAmount("");
      if (mode === "sale") {
        // From the sale popup: keep the student + their tapped card, show the new balance, cashier confirms the charge.
        setStudent((s) => s && { ...s, balance: r.balance });
        return;
      }
      // Stay on the top-up tab, ready for the next student.
      setStudent(null);
      setEntry("");
      setDone({ kind: "topup", amount: r.amount, balance: r.balance });
    } catch (e) {
      setConfirmOpen(false);
      toast(errMsg(e), "error");
    }
  }

  function press(k: (typeof KEYS)[number]) {
    tick(k === "C" || k === "⌫" ? 700 : 1000);
    buzz();
    if (mode === "topup") {
      topupKey.current = crypto.randomUUID();
      return setTopupAmount((p) => (k === "C" ? "" : k === "⌫" ? p.slice(0, -1) : /^\d{0,3}$/.test(p) ? p + k : p));
    }
    if (cart.length) return;
    saleKey.current = crypto.randomUUID();
    setDone(null);
    setKeyed((p) => (k === "C" ? "" : k === "⌫" ? p.slice(0, -1) : /^\d{0,2}$/.test(p) ? p + k : p));
  }

  const toggleButton = (
    <button
      type="button"
      onClick={toggleSidebar}
      aria-expanded={sidebarOpen}
      aria-label="เมนู"
      className="tappable flex h-12 shrink-0 items-center gap-2 rounded-xl border-2 border-border bg-card px-3 text-xl font-semibold transition-colors hover:bg-muted active:bg-fill-strong sm:h-14 sm:px-4"
    >
      <FiSidebar className="h-5 w-5" />
      <span className="hidden sm:inline">เมนู</span>
    </button>
  );
  const itemClass = (active = false) =>
    cn(
      "group font-ui tappable flex min-h-14 w-full items-center gap-3 rounded-xl px-3 py-3 text-left text-lg font-semibold transition-colors",
      active ? "bg-card text-foreground shadow-card" : "text-muted-foreground hover:bg-foreground/5 hover:text-foreground",
    );
  const footerIconClass = "tappable flex h-14 flex-1 items-center justify-center gap-2 rounded-xl border border-border text-base font-semibold text-foreground transition-colors hover:bg-foreground/5";
  const themeLabel = preference === "system" ? "ตามระบบ" : preference === "dark" ? "โหมดมืด" : "โหมดสว่าง";
  // Same frame as the portal's AppShell: shell-coloured sidebar, toggle pinned top-left, logo top-right,
  // user card + icon row at the foot. Collapsed = zero width; below lg it is a drawer.
  const sidebar = (
    <>
      {drawer && <button type="button" aria-label="ปิดเมนู" className="absolute inset-0 z-20 bg-black/40" onClick={() => setDrawer(false)} />}
      <aside
        inert={!sidebarOpen || paymentVisible}
        className={cn(
          "font-ui absolute inset-y-0 left-0 z-30 shrink-0 overflow-hidden bg-shell shadow-card transition-[width] duration-200 ease-ios",
          sidebarOpen ? "w-80" : "w-0",
        )}
      >
        <div className="flex h-full w-80 flex-col">
          <div className="flex h-[4.5rem] shrink-0 items-center gap-3 px-4">
            <button type="button" onClick={() => setDrawer(false)} className="tappable flex h-12 items-center rounded-xl border border-border bg-card px-4 text-base font-semibold">
              ปิดเมนู
            </button>
            <img src="/logo.webp" alt="Helix" className="ml-auto h-7 w-auto dark:invert" />
          </div>
          <nav className="scrollbar-hidden flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto px-3 py-2" aria-label="เมนูบัตรเติมเงิน">
              <div>
                <div className="flex flex-col gap-0.5">
                  {VIEWS.filter((v) => orgWide || isCounterView(v.key)).map(({ key, label, icon: Icon }) => (
                    <button key={key} type="button" aria-current={view === key ? "page" : undefined} onClick={() => (key === "topup" ? openTopup() : setView(key), setDrawer(false))} className={itemClass(view === key)}>
                      <Icon className="h-6 w-6 shrink-0" />
                      <span className="truncate">{label}</span>
                    </button>
                  ))}
                </div>
              </div>
          </nav>
          <div className="mt-auto flex flex-col gap-2 border-t border-border/60 p-3">
            {profile && (
              <button type="button" className="tappable flex min-h-12 items-center gap-3 rounded-xl border border-border bg-card px-4 py-2 text-left text-base font-semibold" onClick={() => navigate("/")}>
                <HomeIcon className="h-6 w-6 shrink-0" />
                <span className="truncate">กลับเมนูหลัก</span>
              </button>
            )}
            {terminal && (
              <div className="flex min-h-12 items-center gap-2 rounded-xl border border-border bg-card px-4 py-1 text-base font-semibold">
                <span className="min-w-0 flex-1 truncate">{terminal.name}</span>
              </div>
            )}
            <div className="flex items-center gap-2.5 rounded-xl bg-card p-2.5 shadow-card">
              {/* Connection status: pulsing ring around the photo — green online, red offline. */}
              <span className="relative flex shrink-0 rounded-full" role="status" aria-label={online ? "ออนไลน์" : "ออฟไลน์"} title={online ? "ออนไลน์" : "ออฟไลน์"}>
                <span aria-hidden className={cn("absolute -inset-1 rounded-full border-2", online ? "border-success" : "border-destructive")} />
                <Avatar name={profile ? profileFullName(profile) : "Helix"} src={profile ? avatarUrl(profile) : null} className="h-12 w-12 text-sm" />
              </span>
              <div className="min-w-0 flex-1">
                <p className="truncate text-base font-semibold leading-tight">{profile ? profileFullName(profile) : ""}</p>
                {profile && <p className="truncate text-base leading-tight text-muted-foreground">{roleSubtitle}</p>}
              </div>
            </div>
            <div className="flex gap-2">
              <button type="button" onClick={cycle} title={themeLabel} aria-label={`Theme: ${preference}. Tap to cycle.`} className={footerIconClass}>
                {preference === "system" ? <Monitor className="h-5 w-5" /> : preference === "dark" ? <Sun className="h-5 w-5" /> : <Moon className="h-5 w-5" />}
                {themeLabel}
              </button>
              <button type="button" onClick={() => void signOut()} title="ออกจากระบบ" aria-label="ออกจากระบบ" className={cn(footerIconClass, "hover:bg-destructive/10 hover:text-destructive")}>
                <LogOut className="h-5 w-5" />
                ออกจากระบบ
              </button>
            </div>
          </div>
        </div>
      </aside>
    </>
  );

  const adminView = (
    <div className="min-h-0 flex-1 overflow-y-auto p-4">
      <Suspense fallback={<PageSpinner />}>
      {view === "slips" && <SlipsTab />}
      {view === "sales" && <SalesHistoryTab />}
      {view === "void" && <VoidTopupTab />}
      {view === "report" && <ReportTab />}
      {view === "products" && <ProductsTab />}
      {view === "terminals" && <TerminalsTab onTestScanner={() => setTestOpen(true)} onTestRfid={() => setRfidTestOpen(true)} />}
      </Suspense>
    </div>
  );

  const keypad = (
    <div className="grid min-h-0 flex-1 grid-cols-3 grid-rows-[repeat(4,minmax(0,1fr))] gap-2 tall:gap-3">
      {KEYS.map((k) => (
        <button
          key={k}
          type="button"
          aria-label={k === "⌫" ? "ลบ" : k === "C" ? "ล้าง" : k}
          onMouseDown={(e) => e.preventDefault()}
          onClick={() => press(k)}
          className={cn("tappable pos-key min-h-0 rounded-2xl border-2 border-border bg-card text-3xl font-bold tall:text-4xl tabular-nums transition-colors active:bg-muted", k === "C" && "pos-key-clear border-destructive/50 text-destructive", k === "⌫" && "bg-muted")}
        >
          {k}
        </button>
      ))}
    </div>
  );

  // The sale screen: one always-focused capture input plus the customer / cart panels.
  const saleBody = (
    <>
      <input
        ref={capture}
        inputMode="none" // scanner/RFID capture only: keep the tablet soft keyboard closed
        className="sr-only"
        aria-label="สแกนบัตรนักเรียน สินค้า หรือพิมพ์ยอดเงิน"
        autoComplete="off"
        value={entry}
        disabled={looking}
        readOnly={paying || topup.isPending}
        onChange={(e) => setEntry(e.target.value)}
        onKeyDown={(e) => {
          if (paying || topup.isPending) return;
          if (e.key === "Escape") return void (setStudent(null), setEntry(""), setPayOpen(false));
          if (e.key !== "Enter") return;
          e.preventDefault();
          const raw = fromThaiLayout(entry.trim());
          setEntry("");
          // Typed digits with a student on screen set the amount; the cashier then confirms with ตัดเงิน.
          if (student && mode === "topup" && /^\d{1,4}$/.test(raw)) return void setTopupAmount(raw);
          if (student && mode === "sale" && !cart.length && /^\d{1,3}$/.test(raw)) return void setKeyed(raw);
          if (pinGate && pinGate.status !== "locked" && /^\d{4}$/.test(raw)) return void charge(raw);
          if (isProductCode(raw)) return void (mode === "sale" ? addByCode(raw) : toast("สแกนสินค้าได้ที่แท็บ POS", "error"));
          else if (raw) void lookup({ card_uid: raw });
        }}
      />

      <div inert={paymentVisible} className="grid min-h-0 flex-1 gap-3 overflow-y-auto overscroll-contain p-3 pb-[max(0.75rem,env(safe-area-inset-bottom))] tall:gap-4 tall:p-4 md:overflow-visible md:grid-cols-[minmax(0,1fr)_21rem] lg:grid-cols-[minmax(0,1fr)_25rem]">
        {/* Customer panel */}
        <section className={cn("flex min-h-[14rem] flex-col items-center justify-center overflow-y-auto rounded-2xl border p-4 text-center md:min-h-0 md:p-6", done ? "border-success/40 bg-success/10" : "border-border bg-card")}>
          {looking ? (
            <Spinner className="size-8" />
          ) : done ? (
            <div role="status" className="flex flex-col items-center gap-2">
              <span className="flex size-24 items-center justify-center rounded-full bg-success text-white shadow-lg" aria-hidden>
                <CheckmarkCircleIcon className="size-14" />
              </span>
              <p className="pt-2 text-3xl font-bold text-success">{done.kind === "sale" ? "ตัดเงินสำเร็จ" : "เติมเงินสำเร็จ"}</p>
              <p className="font-heading text-7xl font-semibold tabular-nums">{formatBaht(done.amount)} ฿</p>
              <p className="pt-6 text-xl text-muted-foreground">ยอดคงเหลือ</p>
              <p className="font-heading text-5xl font-semibold tabular-nums">{formatBaht(done.balance)} ฿</p>
              <Button size="lg" variant="outline" className="mt-6 h-14 px-8 text-lg" onClick={() => setDone(null)}>
                ทำรายการต่อไป
              </Button>
            </div>
          ) : student && mode === "sale" ? (
            <div className="flex h-full min-h-0 w-full flex-col gap-4">
              <ProductGrid products={products} loading={productsLoading} error={productsError} canManage={orgWide} category={category} onCategory={setCategory} onPick={pickProduct} />
            </div>
          ) : student ? (
            <div className="w-full max-w-xl space-y-6">
              <div className="flex items-center justify-center gap-5">
                <Avatar
                  name={student.name}
                  src={studentAvatarUrl({ avatar_path: student.avatar_path, updated_at: student.avatar_updated_at })}
                  className="size-28 text-3xl"
                />
                <div className="min-w-0 text-left">
                  <p className="truncate font-heading text-4xl font-semibold">{student.name}</p>
                  {student.department && <span className="mt-1 inline-block rounded-full bg-primary/10 px-3 py-0.5 text-base font-medium text-primary">{student.department}</span>}
                  <p className="text-xl text-muted-foreground">
                    {student.student_code}
                    {student.classroom ? ` · ${student.classroom}` : ""}
                  </p>
                </div>
              </div>
              <div>
                <p className="text-xl text-muted-foreground">ยอดคงเหลือ</p>
                <p className="font-heading text-7xl font-semibold tabular-nums">{formatBaht(student.balance)} ฿</p>
                {student.daily_limit !== null && (
                  <p className="mt-1 text-lg text-muted-foreground">
                    วงเงินต่อวัน {formatBaht(student.daily_limit)} · ใช้ไปแล้ววันนี้ {formatBaht(student.spent_today)}
                  </p>
                )}
              </div>
              {price !== null && canSell && (
                <p className={cn("text-3xl font-semibold tabular-nums", over && "rounded-xl bg-destructive/10 px-4 py-3 text-destructive")} role={over ? "alert" : undefined}>
                  ยอดชำระ {formatBaht(price)} ฿{over && " — ยอดคงเหลือไม่พอหรือเกินวงเงิน"}
                </p>
              )}
              {student.card_status === "frozen" && <p className="rounded-xl bg-destructive/10 px-4 py-3 text-xl font-semibold text-destructive">บัตรนี้ถูกระงับ — ขายไม่ได้</p>}
              {student.card_status === null && <p className="rounded-xl bg-warning/15 px-4 py-3 text-lg font-medium">นักเรียนยังไม่ได้ผูกบัตร — เติมเงินได้ แต่ขายไม่ได้</p>}
              <div className="flex justify-center gap-2">
                <Button variant="outline" size="lg" className="h-14 px-8 text-lg" onClick={() => setHistoryOpen(true)}>
                  ดูประวัติเติมเงิน
                </Button>
                <Button variant="outline" size="lg" className="h-14 px-8 text-lg font-bold text-destructive" onClick={() => (setStudent(null), setEntry(""))}>
                  ยกเลิก
                </Button>
              </div>
            </div>
          ) : (
            <div className={cn("flex h-full min-h-0 w-full flex-col gap-4", mode === "topup" && "justify-center")}>
              {mode === "topup" && (
                <>
                  <div className="flex items-center justify-center gap-4">
                    <svg viewBox="0 0 120 76" className="w-14 shrink-0 text-accent" aria-hidden>
                      <rect x="1.5" y="1.5" width="117" height="73" rx="9" fill="none" stroke="currentColor" strokeWidth="3" />
                      <rect x="1.5" y="14" width="117" height="14" fill="currentColor" opacity="0.5" />
                      <rect x="12" y="44" width="20" height="14" rx="3" fill="currentColor" opacity="0.35" />
                    </svg>
                    {/* Blinking blue light = reader is waiting for the student's barcode. */}
                    <span className="relative flex size-4 shrink-0" role="status" aria-label="รอสแกนบาร์โค้ดนักเรียน">
                      <span className="relative inline-flex size-4 rounded-full bg-accent motion-safe:animate-pulse" />
                    </span>
                    <p className="text-left font-heading text-3xl font-semibold">สแกนบัตรนักเรียนเพื่อเติมเงิน</p>
                  </div>
                  <div className="flex justify-center">
                    <Button variant="outline" size="lg" className="h-14 px-8 text-lg" onClick={() => setCodeOpen(true)}>
                      <Search className="mr-2 size-5" />
                      ค้นหาข้อมูลนักเรียน
                    </Button>
                  </div>
                </>
              )}
              {mode === "sale" && <ProductGrid products={products} loading={productsLoading} error={productsError} canManage={orgWide} category={category} onCategory={setCategory} onPick={pickProduct} />}
            </div>
          )}
        </section>

        {/* Amount keypad: sale amount / cart, or the cash top-up amount while mode === "topup" */}
        <section className={cn("flex min-h-[28rem] flex-col gap-2 overflow-hidden rounded-2xl border-2 p-3 md:min-h-0 tall:gap-3 tall:p-4", mode === "topup" ? "border-accent bg-accent-soft" : "border-border bg-background")}>
          {mode === "topup" ? (
            <>
              <div className="rounded-xl border-2 border-border bg-card px-4 py-1 text-right tall:py-3">
                <p className="font-heading text-5xl font-bold tabular-nums tall:text-7xl">{topupAmount || "0"} ฿</p>
              </div>
              {keypad}
              <Button size="lg" variant="accent" className="pos-cta h-14 text-2xl font-bold tall:h-20 tall:text-3xl" disabled={!student || topupValue === null || !online || topup.isPending} onClick={() => setConfirmOpen(true)}>
                ยืนยันเติมเงิน
              </Button>
              <Button variant="outline" className="h-14 text-lg" onClick={() => (setStudent(null), setEntry(""), setTopupAmount(""))}>
                ล้างทั้งหมด
              </Button>
            </>
          ) : (
            <>
              {cart.length ? (
                <CartPanel cart={cart} onQty={(id, q) => editCart(setQty(cart, id, q))} onClear={() => editCart([])} />
              ) : (
                <>
                  <div className="rounded-xl border-2 border-border bg-card px-4 py-1 text-right tall:py-3">
                    <p className="font-heading text-5xl font-bold tabular-nums tall:text-7xl">{keyed || "0"} ฿</p>
                  </div>
                  {keypad}
                </>
              )}
              <Button size="lg" className="pos-cta h-14 text-2xl font-bold tall:h-20 tall:text-3xl" disabled={!priceOk || paying || !online} onClick={() => setPayOpen(true)}>
                {paying ? <Spinner /> : "ยืนยันตัดเงิน"}
              </Button>
              {/* Fixed-height slot (same as the top-up clear button) so the keypad is the same size on both screens. */}
              <div className="flex h-14 items-center justify-center" aria-live="polite">
                {price !== null && price > SALE_MAX ? (
                  <p className="text-center text-base font-medium text-destructive">ยอดรวมเกิน {SALE_MAX} บาทต่อรายการ — ลดสินค้า</p>
                ) : (
                  !paying && (
                    <p className="text-center text-base font-medium text-muted-foreground tall:text-lg">
                      {!online ? "ออฟไลน์ — รอเชื่อมต่ออินเทอร์เน็ต" : !priceOk ? "① เลือกสินค้า หรือกดยอดเงิน" : "② กดปุ่มด้านบน แล้วแตะบัตรนักเรียน"}
                    </p>
                  )
                )}
              </div>
            </>
          )}
        </section>
      </div>

      {paymentVisible && (
        <div role="dialog" aria-modal="true" aria-label="ตัดเงิน" className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-6">
          <div className="max-h-full w-full max-w-xl space-y-4 overflow-y-auto rounded-3xl bg-card p-5 text-center shadow-2xl">
            {student ? (
              <>
                <div className="flex items-center gap-4 text-left">
                  <Avatar
                    name={student.name}
                    src={studentAvatarUrl({ avatar_path: student.avatar_path, updated_at: student.avatar_updated_at })}
                    className="size-20 shrink-0 text-3xl"
                  />
                  <div className="min-w-0 space-y-1">
                    <p className="font-heading text-2xl font-semibold leading-snug">{student.name}</p>
                    <p className="flex flex-wrap items-center gap-x-3 gap-y-1 text-lg text-muted-foreground">
                      {student.department && <span className="rounded-full bg-primary/10 px-3 py-0.5 text-base font-medium text-primary">{student.department}</span>}
                      <span>
                        {student.student_code}
                        {student.classroom ? ` · ${student.classroom}` : ""}
                      </span>
                    </p>
                  </div>
                </div>
                <div className="rounded-2xl bg-muted px-4 py-3">
                  <p className="text-lg text-muted-foreground">ยอดคงเหลือ</p>
                  <p className="font-heading text-5xl font-semibold tabular-nums">{formatBaht(student.balance)} ฿</p>
                  {student.daily_limit !== null && (
                    <p className="mt-1 text-lg text-muted-foreground">
                      วงเงินต่อวัน {formatBaht(student.daily_limit)} · ใช้ไปแล้ววันนี้ {formatBaht(student.spent_today)}
                    </p>
                  )}
                </div>
                {price !== null && (
                  <div className="space-y-1">
                    <p className="text-xl text-muted-foreground">ยอดที่จะตัด</p>
                    <p className="font-heading text-5xl font-semibold tabular-nums text-destructive">{formatBaht(price)} ฿</p>
                    {canSell && !over && <p className="text-xl text-muted-foreground">คงเหลือหลังตัด {formatBaht(student.balance - price)} ฿</p>}
                  </div>
                )}
                {price !== null && over && (
                  <p role="alert" className="rounded-xl bg-destructive/10 px-4 py-3 text-xl font-semibold text-destructive">
                    {price > student.balance ? "ยอดคงเหลือไม่พอ" : "เกินวงเงินต่อวัน"}
                  </p>
                )}
                {student.card_status === "frozen" && <p className="rounded-xl bg-destructive/10 px-4 py-3 text-xl font-semibold text-destructive">บัตรนี้ถูกระงับ — ขายไม่ได้</p>}
                {student.card_status === null && <p className="rounded-xl bg-warning/15 px-4 py-3 text-lg font-medium">นักเรียนยังไม่ได้ผูกบัตร — ขายไม่ได้</p>}
                {price !== null && student.card_status === "active" && !student.card_uid && (
                  <p className="rounded-xl bg-warning/15 px-4 py-3 text-lg font-medium">แตะบัตร RFID ของนักเรียนเพื่อตัดเงิน</p>
                )}
              </>
            ) : (
              <div className="flex flex-col items-center gap-4 py-10" role="status">
                {looking ? <Spinner className="size-10" /> : <span className="size-6 rounded-full bg-amber-400 motion-safe:animate-pulse" aria-hidden />}
                <p className="text-4xl font-semibold">แตะบัตรนักเรียน</p>
                {price !== null && <p className="font-heading text-6xl font-semibold tabular-nums text-destructive">{formatBaht(price)} ฿</p>}
              </div>
            )}
            {student && pinGate && (
              <div className="space-y-4 rounded-2xl border border-border bg-background p-5">
                {pinGate.status === "locked" ? (
                  <p role="alert" className="text-xl font-semibold text-destructive">
                    PIN ถูกล็อกชั่วคราว
                    {pinGate.until ? ` — ลองใหม่หลัง ${new Date(pinGate.until).toLocaleTimeString("th-TH", { hour: "2-digit", minute: "2-digit" })} น.` : ""}
                  </p>
                ) : (
                  <>
                    <p className="text-2xl font-semibold">ให้นักเรียนกด PIN 4 หลัก</p>
                    {pinGate.status === "bad" && (
                      <p role="alert" className="text-lg font-semibold text-destructive">
                        PIN ไม่ถูกต้อง{pinGate.attemptsLeft !== undefined ? ` — เหลืออีก ${pinGate.attemptsLeft} ครั้ง` : ""}
                      </p>
                    )}
                    <div className="flex justify-center gap-3" role="status" aria-label={`ใส่แล้ว ${pinDigits.length} จาก 4 หลัก`}>
                      {[0, 1, 2, 3].map((i) => (
                        <span key={i} className={cn("size-5 rounded-full border-2 border-foreground", i < pinDigits.length && "bg-foreground")} />
                      ))}
                    </div>
                    <div className="mx-auto grid max-w-xs grid-cols-3 gap-2">
                      {KEYS.map((k) => (
                        <button
                          key={k}
                          type="button"
                          aria-label={k === "⌫" ? "ลบ" : k === "C" ? "ล้าง" : k}
                          disabled={paying}
                          onMouseDown={(e) => e.preventDefault()}
                          onClick={() => pinPress(k)}
                          className="tappable pos-key h-16 rounded-2xl border-2 border-border bg-card text-3xl font-bold tabular-nums transition-colors active:bg-muted"
                        >
                          {k}
                        </button>
                      ))}
                    </div>
                  </>
                )}
              </div>
            )}
            <div className="flex gap-3">
              <Button variant="outline" className="h-14 flex-1 text-xl font-bold text-destructive" disabled={paying || looking} onClick={() => (setPayOpen(false), setStudent(null), setEntry(""))}>
                {price !== null ? "ยกเลิก" : "ปิด"}
              </Button>
              {price !== null && !pinGate && (
                <Button className="h-14 flex-1 text-xl" disabled={!canSell || !priceOk || over || paying || !online} onClick={() => void charge()}>
                  {paying ? <Spinner /> : "ยืนยัน"}
                </Button>
              )}
            </div>
          </div>
        </div>
      )}
    </>
  );

  // Portalled to <body>: AppShell's sidebar toggle sits in a higher stacking context than the page area.
  return createPortal(
    <div
      className="fixed inset-0 z-40 flex overflow-hidden"
      onClick={(e) => onSale && !(e.target as HTMLElement).closest("input,select,textarea,dialog") && capture.current?.focus()}
    >
      <div className="absolute inset-0 z-0 bg-shell" aria-hidden />
      {sidebar}
      <div className={cn("relative z-10 flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden", view === "topup" ? "bg-accent-soft" : "bg-background")}>
        <header inert={paymentVisible} className={cn("relative flex h-16 shrink-0 tall:h-[5rem] items-center gap-2 border-b px-3 pt-safe sm:gap-3 sm:px-4", view === "topup" ? "border-accent/30 bg-accent-soft" : "border-border bg-card")}>
          {toggleButton}
          {onSale ? (
            <div role="tablist" aria-label="งานหน้าเคาน์เตอร์" className={cn("flex min-w-0 gap-1 rounded-2xl p-1 lg:absolute lg:left-1/2 lg:top-1/2 lg:-translate-x-1/2 lg:-translate-y-1/2", view === "topup" ? "bg-card" : "bg-muted")}>
              {VIEWS.filter((v) => isCounterView(v.key)).map(({ key, label, icon: Icon }) => (
                <button
                  key={key}
                  type="button"
                  role="tab"
                  aria-selected={view === key}
                  onClick={() => (key === "topup" ? openTopup() : setView(key))}
                  className={cn(
                    "tappable flex h-11 min-w-0 items-center gap-1.5 rounded-xl px-3 text-lg font-semibold transition-colors sm:h-12 sm:gap-2 sm:px-6 sm:text-xl",
                    view === key
                      ? key === "topup"
                        ? "bg-accent text-accent-foreground shadow-card" // top-up = blue, so it never reads as the green sale tab
                        : "bg-primary text-primary-foreground shadow-card"
                      : "text-foreground hover:bg-fill-strong",
                  )}
                >
                  <Icon className="h-6 w-6 shrink-0" />
                  <span className="truncate">{label}</span>
                </button>
              ))}
            </div>
          ) : (
            <p className="font-heading truncate text-2xl font-semibold lg:absolute lg:left-1/2 lg:top-1/2 lg:-translate-x-1/2 lg:-translate-y-1/2">{VIEWS.find((v) => v.key === view)?.label}</p>
          )}
          <div className="ml-auto flex shrink-0 items-center gap-1.5 sm:gap-2">
            <span
              role="status"
              className={cn(
                "hidden h-12 items-center gap-2 rounded-full px-4 text-base font-semibold md:flex",
                online ? (view === "topup" ? "bg-accent text-accent-foreground" : "bg-success text-white") : "bg-destructive text-white",
              )}
            >
              <span className="size-3 rounded-full bg-white" aria-hidden />
              {online ? "ออนไลน์" : "ออฟไลน์"}
            </span>
            {onSale && (
              <button
                type="button"
                onClick={() => setTodayOpen(true)}
                aria-label="รายการวันนี้"
                className="tappable flex h-12 items-center rounded-xl border-2 border-border bg-card px-3 text-xl font-semibold transition-colors hover:bg-muted sm:h-14 sm:px-4"
              >
                <ListIcon className="h-5 w-5 sm:hidden" />
                <span className="hidden sm:inline">รายการวันนี้</span>
              </button>
            )}
            <button
              type="button"
              onClick={() => setLeaveOpen(true)}
              aria-label={profile && isCashierOnly(profile.roles) ? "เปลี่ยนเครื่อง" : "ออกจากระบบ"}
              className="tappable flex h-12 items-center gap-2 rounded-xl border-2 border-border bg-card px-3 text-xl font-semibold transition-colors hover:bg-muted sm:h-14 sm:px-4"
            >
              <LogOut className="h-5 w-5" />
              <span className="hidden sm:inline">{profile && isCashierOnly(profile.roles) ? "เปลี่ยนเครื่อง" : "ออกจากระบบ"}</span>
            </button>
          </div>
        </header>
        {!online && onSale && (
          <p className="flex items-center gap-3 bg-destructive/10 px-4 py-3 text-lg font-semibold text-destructive" role="alert">
            <AlertTriangle className="size-6" />
            ออฟไลน์ — ขายและเติมเงินไม่ได้จนกว่าจะเชื่อมต่ออินเทอร์เน็ต
          </p>
        )}
        {!onSale ? adminView : terminalsLoading ? <Spinner className="m-auto size-8" /> : saleBody}
      </div>

      <Modal
        open={leaveOpen}
        onOpenChange={setLeaveOpen}
        title={profile && isCashierOnly(profile.roles) ? "เปลี่ยนเครื่อง" : "ออกจากระบบ"}
        className="max-w-md"
        centered
        footer={
          <div className="flex gap-3">
            <Button type="button" variant="outline" className="h-14 flex-1 border-2 text-xl font-semibold" onClick={() => setLeaveOpen(false)}>
              ยกเลิก
            </Button>
            <Button type="button" className="h-14 flex-1 text-xl font-bold" onClick={() => void signOut()}>
              ออกจากระบบ
            </Button>
          </div>
        }
      >
        <p className="text-xl">
          {cart.length ? "ตะกร้าที่ยังไม่ได้ตัดเงินจะหายไป " : ""}
          ออกจากระบบแล้วกลับไปหน้า PIN เพื่อเลือกเครื่อง
        </p>
      </Modal>
      <Modal open={todayOpen} onOpenChange={setTodayOpen} title="รายการวันนี้" className="max-w-2xl" centered>
        <TodayPanel />
      </Modal>
      <Modal open={historyOpen && !!student} onOpenChange={setHistoryOpen} title="ประวัติเติมเงิน" className="max-w-lg" centered>
        {student && <TopupHistory studentId={student.student_id} />}
      </Modal>
      <Modal open={codeOpen} onOpenChange={(o) => (setCodeOpen(o), !o && setCode(""))} title="ค้นหานักเรียน">
        <form
          className="space-y-3"
          onSubmit={(e) => {
            e.preventDefault();
            const c = code;
            setCode("");
            setCodeOpen(false);
            if (c.trim()) void lookup({ card_uid: c.trim() });
          }}
        >
          <Field label={orgWide ? "รหัสหรือชื่อนักเรียน" : "รหัสนักเรียน"}>
            <Input autoFocus autoComplete="off" value={code} onChange={(e) => setCode(e.target.value)} />
          </Field>
          <p className="text-base text-muted-foreground">
            {orgWide ? "พิมพ์รหัสแล้วกด Enter หรือพิมพ์ชื่อเพื่อเลือกจากรายชื่อ" : "พิมพ์รหัสนักเรียนให้ครบแล้วกด Enter"}
          </p>
          <Button type="submit" className="h-14 w-full text-lg" disabled={!code.trim()}>
            ค้นหา
          </Button>
        </form>
        {/* Cashiers have no student list access, so only org-wide gets name matches. Enter never picks one — tap to choose. */}
        {orgWide && codeOpen && (
          <StudentHits
            term={code}
            onPick={(id) => {
              setCode("");
              setCodeOpen(false);
              void lookup({ student_id: id });
            }}
          />
        )}
      </Modal>
      <Modal open={rfidTestOpen} onOpenChange={setRfidTestOpen} title="ทดสอบเครื่องอ่านบัตร RFID">
        <RfidTest />
      </Modal>
      <Modal open={testOpen} onOpenChange={setTestOpen} title="ทดสอบเครื่องอ่านบาร์โค้ด">
        <ScannerTest />
      </Modal>
      <Modal
        open={confirmOpen && !!student && topupValue !== null}
        onOpenChange={(o) => !o && !topup.isPending && setConfirmOpen(false)}
        title="ยืนยันการเติมเงินสด"
        className="max-w-2xl"
        centered
        footer={
          <div className="flex gap-2">
            <Button type="button" variant="outline" className="h-16 flex-1 text-xl" disabled={topup.isPending} onClick={() => setConfirmOpen(false)}>
              ยกเลิก
            </Button>
            <Button type="button" className="h-16 flex-[2] text-xl" disabled={topup.isPending || !online} onClick={() => void confirmTopup()}>
              {topup.isPending ? (
                <span role="status" className="flex items-center gap-3">
                  {/* Blinking amber light = the top-up request is in flight. */}
                  <span className="relative flex size-4 shrink-0">
                    <span className="relative inline-flex size-4 rounded-full bg-amber-300 motion-safe:animate-pulse" />
                  </span>
                  กำลังเติมเงิน…
                </span>
              ) : (
                "ยืนยันเติมเงิน"
              )}
            </Button>
          </div>
        }
      >
        {student && topupValue !== null && (
          <dl className="space-y-6 py-2 text-2xl">
            <div className="flex flex-col items-center gap-3 text-center">
              <Avatar
                name={student.name}
                src={studentAvatarUrl({ avatar_path: student.avatar_path, updated_at: student.avatar_updated_at })}
                className="size-32 text-4xl"
              />
              <div className="space-y-1">
                <p className="font-heading text-3xl font-semibold">{student.name}</p>
                <p className="flex flex-wrap items-center justify-center gap-x-3 text-lg text-muted-foreground">
                  {student.department && <span className="rounded-full bg-primary/10 px-3 py-0.5 text-base font-medium text-primary">{student.department}</span>}
                  <span>
                    {student.student_code}
                    {student.classroom ? ` · ${student.classroom}` : ""}
                  </span>
                </p>
              </div>
            </div>
            <div className="flex justify-between gap-3">
              <dt className="text-muted-foreground">เติมเงินสด</dt>
              <dd className="text-7xl font-bold tabular-nums text-success">{formatBaht(topupValue)} ฿</dd>
            </div>
            <div className="flex justify-between gap-3">
              <dt className="text-muted-foreground">ยอดคงเหลือ</dt>
              <dd className="tabular-nums">
                {formatBaht(student.balance)} → <span className="font-semibold text-success">{formatBaht(student.balance + topupValue)} ฿</span>
              </dd>
            </div>
          </dl>
        )}
      </Modal>
    </div>,
    document.body,
  );
}

/** Tap-to-add tiles for the active catalogue, filtered by category chip. */
const ProductGrid = memo(ProductGridImpl);
function ProductGridImpl({
  products,
  loading,
  error,
  canManage,
  category,
  onCategory,
  onPick,
}: {
  products: PosProduct[];
  loading: boolean;
  error: unknown;
  canManage: boolean;
  category: string | null;
  onCategory: (c: string | null) => void;
  onPick: (p: PosProduct) => void;
}) {
  if (loading) return <Spinner className="mx-auto size-8" />;
  if (error) return <p className="text-lg text-destructive">โหลดรายการสินค้าไม่สำเร็จ — {errMsg(error)}</p>;
  if (products.length === 0)
    return (
      <p className="m-auto text-lg text-muted-foreground">ยังไม่มีสินค้าที่เปิดขาย{canManage ? ' — เพิ่มได้ที่แท็บ "สินค้า" ในแถบด้านข้าง' : " — แจ้งผู้ดูแลเพื่อเพิ่มสินค้า"}</p>
    );
  const cats = [...new Set(products.map(categoryOf))].sort();
  const shown = products.filter((p) => !category || categoryOf(p) === category);
  const chip = (active: boolean) =>
    cn("tappable flex h-12 shrink-0 items-center rounded-full border-2 px-6 text-xl font-semibold tall:h-14", active ? "border-primary bg-primary text-primary-foreground" : "border-border bg-card");
  return (
    <div className="flex min-h-0 flex-1 flex-col gap-3 text-left">
      <div className="scrollbar-hidden flex shrink-0 gap-2 overflow-x-auto pb-1" role="tablist" aria-label="หมวดหมู่สินค้า">
        <button type="button" role="tab" aria-selected={!category} className={chip(!category)} onMouseDown={(e) => e.preventDefault()} onClick={() => onCategory(null)}>
          ทั้งหมด
        </button>
        {cats.map((c) => (
          <button key={c} type="button" role="tab" aria-selected={category === c} className={chip(category === c)} onMouseDown={(e) => e.preventDefault()} onClick={() => onCategory(c)}>
            {c}
          </button>
        ))}
      </div>
      <div className="grid min-h-0 flex-1 auto-rows-min grid-cols-[repeat(auto-fill,minmax(9rem,1fr))] content-start gap-2 overflow-y-auto">
        {shown.map((p) => (
          <button
            key={p.id}
            type="button"
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => onPick(p)}
            className="tappable pos-key flex flex-col overflow-hidden rounded-2xl border-2 border-border bg-card text-left transition-colors active:bg-muted"
          >
            <div className="aspect-[2/1] w-full bg-muted">
              {productImageUrl(p) ? (
                <img src={productImageUrl(p)!} alt="" loading="lazy" className="size-full object-cover" />
              ) : (
                <span className="flex size-full items-center justify-center text-base text-muted-foreground">ไม่มีรูป</span>
              )}
            </div>
            <span className="flex flex-col px-3 pb-2.5 pt-2">
              <span className="line-clamp-2 text-lg font-semibold leading-snug">{p.name}</span>
              <span className="text-2xl font-bold tabular-nums text-primary">{p.price} ฿</span>
              <span className="truncate text-base text-muted-foreground">{categoryOf(p)}</span>
            </span>
          </button>
        ))}
      </div>
    </div>
  );
}

/** Cart lines with quantity steppers; replaces the keypad while the cart has items. */
function CartPanel({ cart, onQty, onClear }: { cart: CartLine[]; onQty: (productId: string, qty: number) => void; onClear: () => void }) {
  const step = "tappable pos-key size-14 shrink-0 rounded-xl border-2 border-border bg-card text-3xl font-bold active:bg-muted";
  return (
    <div className="flex min-h-0 flex-1 flex-col gap-2">
      <div className="flex items-center justify-between">
        <p className="font-ui text-xl font-semibold">ตะกร้า ({cart.reduce((n, l) => n + l.qty, 0)} ชิ้น)</p>
        <button type="button" className="tappable h-12 rounded-xl border border-border px-4 text-base font-semibold text-destructive" onMouseDown={(e) => e.preventDefault()} onClick={onClear}>
          ล้างตะกร้า
        </button>
      </div>
      <ul className="min-h-0 flex-1 divide-y divide-border overflow-y-auto">
        {cart.map((l) => (
          <li key={l.product.id} className="flex items-center gap-2 py-2.5">
            <div className="min-w-0 flex-1">
              <p className="truncate text-lg font-semibold">{l.product.name}</p>
              <p className="text-base tabular-nums text-muted-foreground">
                {l.product.price} ฿ × {l.qty} = {l.product.price * l.qty} ฿
              </p>
            </div>
            <button type="button" className={step} aria-label={`ลด ${l.product.name}`} onMouseDown={(e) => e.preventDefault()} onClick={() => onQty(l.product.id, l.qty - 1)}>
              −
            </button>
            <span className="w-8 text-center text-2xl font-semibold tabular-nums">{l.qty}</span>
            <button type="button" className={step} aria-label={`เพิ่ม ${l.product.name}`} onMouseDown={(e) => e.preventDefault()} onClick={() => onQty(l.product.id, l.qty + 1)}>
              +
            </button>
          </li>
        ))}
      </ul>
      <div className="rounded-xl border-2 border-border bg-card px-4 py-1 text-right tall:py-3">
        <p className="text-lg text-muted-foreground">ยอดรวม</p>
        <p className="font-heading text-5xl font-semibold tabular-nums">{cartTotal(cart)} ฿</p>
      </div>
    </div>
  );
}

/** Org-wide only: a cashier has no student list, so this match list is never mounted for them. */
function StudentHits({ term, onPick }: { term: string; onPick: (id: string) => void }) {
  const { data: hits = [] } = useStudentSearch(term);
  if (hits.length === 0) return null;
  return (
    <ul className="mt-3 space-y-1" aria-label="รายชื่อที่ตรงกัน">
      {hits.map((h) => (
        <li key={h.id}>
          <button type="button" className="flex min-h-16 w-full items-center gap-3 rounded-xl border border-border px-3 py-2 text-left text-lg hover:bg-foreground/5" onClick={() => onPick(h.id)}>
            <Avatar name={`${h.first_name} ${h.last_name}`} src={studentAvatarUrl(h)} className="size-12 shrink-0 text-base" />
            <span className="min-w-0">
              <span className="block truncate font-semibold">
                {h.prefix ?? ""}
                {h.first_name} {h.last_name}
              </span>
              <span className="block text-base text-muted-foreground">{h.student_code}</span>
            </span>
          </button>
        </li>
      ))}
    </ul>
  );
}

/** Shows what the reader typed and how fast; nothing is looked up or charged. A scanner "types" a whole code in well under 50 ms per key. */
/** Tap a card on the RFID reader: shows what it typed, how it decodes, and which student (if any) the UID is bound to. Read-only. */
function RfidTest() {
  type Result =
    | { kind: "ok"; raw: string; uid: string; perKey: number; student: string | null | undefined }
    | { kind: "slow"; raw: string; perKey: number }
    | { kind: "noEnter"; raw: string };
  const [result, setResult] = useState<Result | null>(null);
  const [value, setValue] = useState("");
  const [focused, setFocused] = useState(true);
  const first = useRef(0);
  const input = useRef<HTMLInputElement>(null);
  const noEnter = useRef<number | undefined>(undefined);
  useEffect(() => () => window.clearTimeout(noEnter.current), []);

  async function finish(raw: string) {
    window.clearTimeout(noEnter.current);
    const perKey = (performance.now() - first.current) / raw.length;
    setValue("");
    if (perKey >= 50) return setResult({ kind: "slow", raw, perKey });
    const uid = fromThaiLayout(raw.trim());
    setResult({ kind: "ok", raw, uid, perKey, student: undefined });
    let student: string | null = null;
    try {
      student = (await posLookup({ card_uid: uid })).name;
    } catch {
      /* not bound (or no permission): shown as "not bound" */
    }
    setResult((r) => (r && r.kind === "ok" && r.raw === raw ? { ...r, student } : r));
  }

  return (
    <div className="space-y-4" onClick={() => input.current?.focus()}>
      <input
        ref={input}
        autoFocus
        autoComplete="off"
        inputMode="none" // scanner/RFID capture only: keep the tablet soft keyboard closed
        className="sr-only"
        aria-label="ช่องรับสัญญาณเครื่องอ่านบัตร RFID"
        value={value}
        onFocus={() => setFocused(true)}
        onBlur={() => setFocused(false)}
        onChange={(e) => {
          if (!value) first.current = performance.now();
          const next = e.target.value;
          setValue(next);
          window.clearTimeout(noEnter.current);
          if (next) noEnter.current = window.setTimeout(() => (setResult({ kind: "noEnter", raw: next }), setValue("")), 1500);
        }}
        onKeyDown={(e) => {
          if (e.key !== "Enter" || !value) return;
          e.preventDefault();
          void finish(value);
        }}
      />

      <div
        role="status"
        aria-live="polite"
        className={cn("space-y-1 rounded-2xl border-2 p-5", !result ? "border-warning/50 bg-warning/10" : result.kind === "ok" ? "border-success/50 bg-success/10" : "border-destructive/40 bg-destructive/10")}
      >
        {!result ? (
          <>
            <p className="text-2xl font-bold">{focused ? "พร้อมแล้ว — แตะบัตร RFID ที่เครื่องอ่านได้เลย" : "แตะที่หน้าต่างนี้ก่อน แล้วค่อยแตะบัตร"}</p>
            <p className="text-lg text-muted-foreground">ระบบจะไม่ตัดเงิน เป็นการทดสอบเท่านั้น</p>
          </>
        ) : result.kind === "ok" ? (
          <>
            <p className="text-2xl font-bold text-success">อ่านบัตรได้</p>
            <p className="text-lg">
              รหัสบัตร <span className="font-mono text-xl font-bold">{result.uid}</span> · เร็ว {result.perKey.toFixed(0)} ms/ตัว
            </p>
            <p className="text-lg">
              {result.student === undefined ? "กำลังตรวจว่าผูกกับนักเรียนหรือยัง…" : result.student ? <>ผูกกับ <span className="font-semibold">{result.student}</span></> : "ยังไม่ได้ผูกบัตรนี้กับนักเรียน"}
            </p>
            {result.raw !== result.uid && <p className="text-base text-muted-foreground">แป้นพิมพ์เป็นภาษาไทย (ได้ "{result.raw}") — ระบบแปลงให้อัตโนมัติ แต่ควรสลับเป็นภาษาอังกฤษ</p>}
          </>
        ) : (
          <>
            <p className="text-2xl font-bold text-destructive">{result.kind === "noEnter" ? "อ่านได้ แต่เครื่องไม่ส่ง Enter" : "สัญญาณช้าเหมือนพิมพ์มือ"}</p>
            <p className="text-lg">
              {result.kind === "noEnter" ? "ตั้งค่าเครื่องอ่านให้ส่ง Enter (CR) ต่อท้าย ตามคู่มือของเครื่อง" : "ตรวจสาย USB หรือการเชื่อมต่อของเครื่องอ่าน"}
            </p>
            <p className="break-all font-mono text-base text-muted-foreground">ได้รับ: {result.raw}</p>
          </>
        )}
      </div>

      {result && (
        <Button
          variant="outline"
          className="h-14 w-full text-lg"
          onClick={(e) => {
            e.stopPropagation();
            setResult(null);
            input.current?.focus();
          }}
        >
          ทดสอบอีกครั้ง
        </Button>
      )}
    </div>
  );
}

function ScannerTest() {
  type Result =
    | { kind: "ok"; text: string; perKey: number }
    | { kind: "mismatch"; text: string; perKey: number; thai: boolean }
    | { kind: "slow"; text: string; perKey: number }
    | { kind: "noEnter"; text: string };
  const [result, setResult] = useState<Result | null>(null);
  const [okCount, setOkCount] = useState(0);
  const [value, setValue] = useState("");
  const [focused, setFocused] = useState(true);
  const first = useRef(0);
  const input = useRef<HTMLInputElement>(null);
  const noEnter = useRef<number | undefined>(undefined);
  const bars = useRef<SVGSVGElement>(null);
  useEffect(() => {
    if (bars.current) JsBarcode(bars.current, TEST_CODE, { format: "CODE128", height: 110, width: 2.4, fontSize: 18, margin: 12 });
  }, []);
  useEffect(() => () => window.clearTimeout(noEnter.current), []);

  function finish(text: string) {
    window.clearTimeout(noEnter.current);
    const perKey = (performance.now() - first.current) / text.length;
    setValue("");
    if (perKey >= 50) return setResult({ kind: "slow", text, perKey });
    if (text === TEST_CODE) {
      setOkCount((n) => n + 1);
      return setResult({ kind: "ok", text, perKey });
    }
    setResult({ kind: "mismatch", text, perKey, thai: /[฀-๿]/.test(text) });
  }

  const tone =
    !result ? "border-warning/50 bg-warning/10" : result.kind === "ok" ? "border-success/50 bg-success/10" : "border-destructive/40 bg-destructive/10";

  return (
    <div className="space-y-4" onClick={() => input.current?.focus()}>
      {/* The reader "types" here; kept off-screen so nobody tries to type into it. */}
      <input
        ref={input}
        autoFocus
        autoComplete="off"
        inputMode="none" // scanner/RFID capture only: keep the tablet soft keyboard closed
        className="sr-only"
        aria-label="ช่องรับสัญญาณเครื่องอ่านบาร์โค้ด"
        value={value}
        onFocus={() => setFocused(true)}
        onBlur={() => setFocused(false)}
        onChange={(e) => {
          if (!value) first.current = performance.now();
          const next = e.target.value;
          setValue(next);
          // Characters but no Enter within 1.5 s: the reader isn't sending a suffix.
          window.clearTimeout(noEnter.current);
          if (next) noEnter.current = window.setTimeout(() => (setResult({ kind: "noEnter", text: next }), setValue("")), 1500);
        }}
        onKeyDown={(e) => {
          if (e.key !== "Enter" || !value) return;
          e.preventDefault();
          finish(value);
        }}
      />

      {/* Status — the one thing to look at */}
      <div role="status" aria-live="polite" className={cn("flex items-center gap-4 rounded-2xl border-2 p-5", tone)}>
        {!result ? (
          <>
            <span className="relative flex size-6 shrink-0" aria-hidden>
              <span className="relative inline-flex size-6 rounded-full bg-amber-400" />
            </span>
            <div className="min-w-0">
              <p className="text-2xl font-bold">{focused ? "พร้อมแล้ว — ยิงบาร์โค้ดด้านล่างได้เลย" : "แตะที่หน้าต่างนี้ก่อน แล้วค่อยยิง"}</p>
              <p className="text-lg text-muted-foreground">ระบบจะไม่ค้นหาหรือตัดเงิน เป็นการทดสอบเท่านั้น</p>
            </div>
          </>
        ) : result.kind === "ok" ? (
          <>
            <span className="flex size-14 shrink-0 items-center justify-center rounded-full bg-success text-white" aria-hidden>
              <CheckmarkCircleIcon className="h-9 w-9" />
            </span>
            <div className="min-w-0">
              <p className="text-2xl font-bold text-success">เครื่องอ่านทำงานปกติ</p>
              <p className="text-lg">อ่านถูกต้องครบ {result.text.length} ตัวอักษร · เร็ว {result.perKey.toFixed(0)} ms/ตัว</p>
              {okCount > 1 && <p className="text-base text-muted-foreground">ยิงสำเร็จแล้ว {okCount} ครั้ง</p>}
            </div>
          </>
        ) : (
          <>
            <span className="flex size-14 shrink-0 items-center justify-center rounded-full bg-destructive text-white" aria-hidden>
              <AlertTriangle className="h-8 w-8" />
            </span>
            <div className="min-w-0">
              <p className="text-2xl font-bold text-destructive">
                {result.kind === "noEnter" ? "อ่านได้ แต่เครื่องไม่ส่ง Enter" : result.kind === "slow" ? "สัญญาณช้าเหมือนพิมพ์มือ" : "อ่านได้ แต่ตัวอักษรไม่ตรง"}
              </p>
              <p className="text-lg">
                {result.kind === "noEnter"
                  ? "ตั้งค่าเครื่องอ่านให้ส่ง Enter (CR) ต่อท้าย ตามคู่มือของเครื่อง"
                  : result.kind === "slow"
                    ? "ถ้าใช้เครื่องยิงจริงอยู่ ให้ตรวจสายหรือการเชื่อมต่อบลูทูธ"
                    : result.thai
                      ? "แป้นพิมพ์ของเครื่องเป็นภาษาไทยอยู่ — เปลี่ยนเป็นภาษาอังกฤษ แล้วยิงใหม่"
                      : "ตรวจว่าเครื่องอ่านตั้งเป็นโหมดแป้นพิมพ์ (HID) และภาษาอังกฤษ (US)"}
              </p>
              <p className="mt-1 break-all font-mono text-base text-muted-foreground">ได้รับ: {result.text}</p>
            </div>
          </>
        )}
      </div>

      {/* Steps */}
      <ol className="grid gap-2 text-lg">
        {["เล็งเครื่องยิงที่บาร์โค้ดด้านล่าง", "กดปุ่มยิงที่เครื่อง", "ดูผลในกล่องด้านบน"].map((t, i) => (
          <li key={t} className="flex items-center gap-3 rounded-xl bg-muted px-4 py-3">
            <span className="flex size-9 shrink-0 items-center justify-center rounded-full bg-foreground text-lg font-bold text-background">{i + 1}</span>
            {t}
          </li>
        ))}
      </ol>

      <div className="flex justify-center rounded-2xl border border-border bg-white p-3">
        <svg ref={bars} role="img" aria-label={`บาร์โค้ดทดสอบ ${TEST_CODE}`} className="h-auto max-w-full" />
      </div>

      {result && (
        <Button
          variant="outline"
          className="h-14 w-full text-lg"
          onClick={(e) => {
            e.stopPropagation();
            setResult(null);
            input.current?.focus();
          }}
        >
          ทดสอบอีกครั้ง
        </Button>
      )}

      {!result && (
        <details className="rounded-xl border border-border px-4 py-3 text-lg">
          <summary className="cursor-pointer font-semibold">ยิงแล้วไม่มีอะไรขึ้นเลย?</summary>
          <ul className="mt-2 list-disc space-y-1 pl-6 text-base">
            <li>ตรวจว่าเครื่องอ่านเปิดอยู่ และเชื่อมต่อกับแท็บเล็ตนี้ (สาย USB หรือบลูทูธ)</li>
            <li>ตั้งเครื่องอ่านเป็นโหมดแป้นพิมพ์ (HID / Keyboard)</li>
            <li>แป้นพิมพ์ของแท็บเล็ตต้องเป็นภาษาอังกฤษ</li>
            <li>แตะที่หน้าต่างนี้หนึ่งครั้งก่อนยิง</li>
          </ul>
        </details>
      )}
    </div>
  );
}

/** The caller's own shift today, with void for their own rows. */
/** The student's last 10 transactions on the POS card: time · type · amount (voided ones struck through). */
function TopupHistory({ studentId }: { studentId: string }) {
  const { data = [], isLoading } = usePosStudentTopups(studentId, true);
  if (isLoading) return <Spinner className="mx-auto size-6" />;
  if (data.length === 0) return <p className="py-6 text-center text-lg text-muted-foreground">ยังไม่มีประวัติเติมเงิน</p>;
  return (
    <ul className="max-h-[60vh] divide-y divide-border overflow-y-auto">
      {data.map((t) => (
        <li key={t.id} className={cn("flex items-center justify-between gap-3 py-3 text-base", t.voided_at && "text-muted-foreground line-through")}>
          <span className="min-w-0 truncate">
            {new Date(t.created_at).toLocaleString("th-TH", { day: "numeric", month: "short", year: "2-digit", hour: "2-digit", minute: "2-digit" })} · {TX_TYPE_LABEL[t.type]}
            {t.voided_at && " (ยกเลิก)"}
          </span>
          <span className={cn("shrink-0 font-semibold tabular-nums", !t.voided_at && "text-success")}>+{formatBaht(t.amount)} ฿</span>
        </li>
      ))}
    </ul>
  );
}

function TodayPanel() {
  const { data, isLoading, error } = usePosMyToday();
  const voidTx = usePosVoid();
  const toast = useToast();
  const [filter, setFilter] = useState<"all" | "sale" | "topup_cash" | "voided">("all");
  const [targetId, setTargetId] = useState<string | null>(null);
  const [reason, setReason] = useState("");
  const [voidError, setVoidError] = useState<string | null>(null);

  const txs = data?.transactions ?? [];
  const target = txs.find((t) => t.id === targetId) ?? null;
  const shown = txs.filter((t) => (filter === "all" ? true : filter === "voided" ? !!t.voided_at : t.type === filter && !t.voided_at));
  const voidedCount = txs.filter((t) => t.voided_at).length;
  const time = (iso: string) => new Date(iso).toLocaleTimeString("th-TH", { hour: "2-digit", minute: "2-digit" });

  function close() {
    setTargetId(null);
    setReason("");
    setVoidError(null);
  }

  async function confirmVoid() {
    if (!target || !reason.trim()) return;
    setVoidError(null);
    try {
      await voidTx.mutateAsync({ tx_id: target.id, reason: reason.trim() });
      toast(`ยกเลิกรายการของ ${target.student_name} แล้ว`);
      close();
    } catch (e) {
      setVoidError(errMsg(e));
    }
  }

  const chip = (active: boolean) =>
    cn(
      "tappable flex h-12 shrink-0 items-center rounded-full border px-5 text-lg font-semibold transition-colors",
      active ? "border-foreground bg-foreground text-background" : "border-border bg-card hover:bg-foreground/5",
    );
  const typeBadge = (type: string) =>
    type === "sale" ? "bg-sky-500/15 text-sky-700 dark:text-sky-300" : type === "topup_cash" ? "bg-success/15 text-success" : "bg-muted text-muted-foreground";

  return (
    <div className="space-y-4">
      {isLoading && <Spinner className="mx-auto size-8" />}
      {error && <p className="rounded-xl bg-destructive/10 px-4 py-3 text-lg text-destructive">{errMsg(error)}</p>}
      {data && (
        <>
          <dl className="grid grid-cols-2 gap-3">
            <div className="rounded-2xl border border-border bg-card p-4">
              <dt className="text-lg text-muted-foreground">ขายสินค้า · {data.sales_count} ครั้ง</dt>
              <dd className="text-3xl font-bold tabular-nums">{formatBaht(data.sales_total)} ฿</dd>
            </div>
            <div className="rounded-2xl border border-border bg-card p-4">
              <dt className="text-lg text-muted-foreground">เติมเงินสด</dt>
              <dd className="text-3xl font-bold tabular-nums">{formatBaht(data.topup_total)} ฿</dd>
            </div>
          </dl>

          <div className="scrollbar-hidden flex gap-2 overflow-x-auto pb-1" role="tablist" aria-label="ประเภทรายการ">
            {(
              [
                ["all", `ทั้งหมด (${txs.length})`],
                ["sale", "ขายสินค้า"],
                ["topup_cash", "เติมเงินสด"],
                ["voided", `ยกเลิกแล้ว (${voidedCount})`],
              ] as const
            ).map(([key, label]) => (
              <button key={key} type="button" role="tab" aria-selected={filter === key} className={chip(filter === key)} onClick={() => setFilter(key)}>
                {label}
              </button>
            ))}
          </div>

          <ul className="max-h-[50vh] space-y-2 overflow-y-auto">
            {shown.map((t) => {
              const canVoid = !t.voided_at && (t.type === "sale" || t.type === "topup_cash");
              return (
                <li key={t.id} className={cn("rounded-2xl border border-border bg-card p-4", t.voided_at && "bg-muted/60")}>
                  <div className="flex items-start gap-3">
                    <div className="min-w-0 flex-1">
                      <p className={cn("truncate text-lg font-semibold", t.voided_at && "text-muted-foreground")}>{t.student_name}</p>
                      <div className="mt-1 flex flex-wrap items-center gap-2">
                        <span className="text-lg tabular-nums text-muted-foreground">{time(t.created_at)} น.</span>
                        <span className={cn("whitespace-nowrap rounded-full px-3 py-0.5 text-sm font-semibold", typeBadge(t.type))}>{TX_TYPE_LABEL[t.type]}</span>
                        {t.voided_at && <span className="whitespace-nowrap rounded-full bg-destructive/15 px-3 py-0.5 text-sm font-semibold text-destructive">ยกเลิกแล้ว {time(t.voided_at)} น.</span>}
                      </div>
                    </div>
                    <span className={cn("shrink-0 text-2xl font-bold tabular-nums", t.voided_at && "text-muted-foreground line-through")}>{formatBaht(Math.abs(t.amount))} ฿</span>
                  </div>
                  {canVoid && (
                    <div className="mt-3 flex justify-end border-t border-border pt-3">
                      <button
                        type="button"
                        className="tappable h-12 rounded-xl border border-destructive/40 px-5 text-base font-semibold text-destructive hover:bg-destructive/10"
                        aria-label={`ยกเลิกรายการ ${t.student_name} ${formatBaht(Math.abs(t.amount))} บาท`}
                        onClick={() => setTargetId(t.id)}
                      >
                        ยกเลิกรายการ
                      </button>
                    </div>
                  )}
                </li>
              );
            })}
            {shown.length === 0 && <li className="rounded-2xl border border-dashed border-border px-4 py-10 text-center text-lg text-muted-foreground">ยังไม่มีรายการ</li>}
          </ul>
          <p className="text-base text-muted-foreground">ยกเลิกได้เฉพาะรายการของตัวเองในวันนี้</p>
        </>
      )}

      <Modal
        open={!!target}
        onOpenChange={(o) => !o && !voidTx.isPending && close()}
        title="ยกเลิกรายการ"
        className="max-w-lg"
        footer={
          <div className="flex gap-3">
            <Button variant="outline" className="h-14 flex-1 text-lg" disabled={voidTx.isPending} onClick={close}>
              ไม่ยกเลิก
            </Button>
            <Button variant="destructive" className="h-14 flex-[1.4] text-lg" disabled={!reason.trim() || voidTx.isPending} onClick={() => void confirmVoid()}>
              {voidTx.isPending ? <Spinner /> : "ยืนยันยกเลิกรายการ"}
            </Button>
          </div>
        }
      >
        {target && (
          <div className="space-y-4">
            {/* What is being undone, in big type */}
            <div className="rounded-2xl border border-border bg-card p-4">
              <div className="flex items-start justify-between gap-3">
                <div className="min-w-0">
                  <p className="truncate text-xl font-semibold">{target.student_name}</p>
                  <p className="text-lg text-muted-foreground">
                    {TX_TYPE_LABEL[target.type]} · เวลา {time(target.created_at)}
                  </p>
                </div>
                <p className="shrink-0 text-3xl font-bold tabular-nums">{formatBaht(Math.abs(target.amount))} ฿</p>
              </div>
            </div>
            <p className="flex items-start gap-3 rounded-xl bg-warning/15 px-4 py-3 text-lg">
              <AlertTriangle className="mt-0.5 h-6 w-6 shrink-0 text-warning" />
              {target.type === "topup_cash"
                ? `ยอดเติม ${formatBaht(Math.abs(target.amount))} ฿ จะถูกหักออกจากบัตร — คืนเงินสดให้ผู้เติมด้วย`
                : `เงิน ${formatBaht(Math.abs(target.amount))} ฿ จะคืนเข้าบัตรของนักเรียน`}
            </p>

            <div className="space-y-2">
              <p className="text-lg font-semibold">
                เหตุผล <span className="text-destructive">*</span>
              </p>
              <div className="flex flex-wrap gap-2">
                {(target.type === "topup_cash" ? ["กดยอดผิด", "เติมผิดคน", "ผู้ปกครองขอคืน"] : ["กดยอดผิด", "สแกนผิดคน", "นักเรียนเปลี่ยนใจ", "สินค้าหมด"]).map((r) => (
                  <button key={r} type="button" className={chip(reason === r)} onClick={() => setReason(r)}>
                    {r}
                  </button>
                ))}
              </div>
              <Input value={reason} onChange={(e) => setReason(e.target.value)} placeholder="เลือกด้านบน หรือพิมพ์เหตุผลเอง" aria-label="เหตุผลที่ยกเลิก" />
            </div>

            {voidError && <p className="rounded-xl bg-destructive/10 px-4 py-3 text-lg font-semibold text-destructive">{voidError}</p>}
          </div>
        )}
      </Modal>
    </div>
  );
}
