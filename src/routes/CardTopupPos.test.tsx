import { onlineManager, QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { PosTab } from "./CardTopupPos";

const sale = vi.fn();
const basket = vi.fn();
const lookup = vi.fn();
vi.mock("@/hooks/usePosDevice", () => ({ useBackLock: vi.fn(), useWakeLock: vi.fn() }));
vi.mock("@/components/Toast", () => ({ useToast: () => vi.fn() }));
vi.mock("@/components/ThemeProvider", () => ({ useTheme: () => ({}) }));
vi.mock("@/components/Modal", () => ({ Modal: () => null }));
vi.mock("@/auth/AuthProvider", () => ({ useAuth: () => ({ profile: null }) }));
vi.mock("react-router-dom", () => ({ useNavigate: () => vi.fn() }));
vi.mock("@/hooks/useProfiles", () => ({ useRoleSubtitle: () => "" }));
vi.mock("@/hooks/useAvatar", () => ({ studentAvatarUrl: () => "" }));
vi.mock("@/components/icons", () => new Proxy({}, { has: () => true, get: (_, key) => key === "then" ? undefined : () => null }));
const rpc = vi.hoisted(() => vi.fn());
vi.mock("@/lib/supabase", () => ({ supabase: { rpc } }));

async function settle() {
  await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
}

let root: ReturnType<typeof createRoot>;
let reader: HTMLInputElement;
beforeEach(async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.spyOn(navigator, "onLine", "get").mockReturnValue(false);
  onlineManager.setOnline(false);
  lookup.mockImplementation(async ({ card_uid }) => ({ name: card_uid, student_id: card_uid, balance: 500, card_status: "active", daily_limit: null }));
  rpc.mockImplementation(async (name, args) => {
    if (name === "pos_boot") return { data: { terminals: [], products: [{ id: "milk", name: "Milk", active: true, code: "P-000001", price: 12 }] } };
    if (name === "pos_lookup") return { data: await lookup({ card_uid: args.p_card_uid }) };
    if (name === "pos_sale") return { data: await sale(args) };
    if (name === "pos_sale_items") return { data: await basket(args) };
    return { error: { message: "unknown" } };
  });
  const client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { networkMode: "offlineFirst" } } });
  root = createRoot(document.createElement("div"));
  await act(async () => root.render(<QueryClientProvider client={client}><PosTab orgWide={false} /></QueryClientProvider>));
  await settle();
  reader = document.querySelector<HTMLInputElement>("input.sr-only")!;
});
afterEach(async () => {
  await act(async () => root.unmount());
  onlineManager.setOnline(true);
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.resetAllMocks();
});

async function scan(value: string) {
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(reader, value);
    reader.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await act(async () => { reader.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true })); });
}
const dialog = () => document.querySelector('[role="dialog"]');
const button = (text: string) => [...dialog()!.querySelectorAll("button")].find((b) => b.textContent === text)!;
async function confirmSale() {
  await act(async () => button("ยืนยัน").click());
  await settle();
}

it("drops the previous payer when neither card nor student code matches", async () => {
  await scan("qr_A");
  await scan("100");
  lookup.mockRejectedValueOnce(Error("unknown"));
  await scan("UNKNOWN");
  expect(dialog()).toBeNull();
  expect(sale).not.toHaveBeenCalled();
});

it("requires a new confirmation when switching cards during PIN entry", async () => {
  sale.mockResolvedValueOnce({ ok: false, status: "pin_required" });
  await scan("qr_A");
  await scan("100");
  await confirmSale();
  expect(dialog()?.textContent).toContain("PIN");
  await scan("qr_B");
  expect(dialog()?.textContent).toContain("qr_B");
  expect(dialog()?.textContent).not.toContain("PIN");
  expect(button("ยืนยัน").disabled).toBe(false);
  expect(sale).toHaveBeenCalledTimes(1);
});

it("blocks cancellation, Escape and scans until the debit finishes", async () => {
  let finish!: (value: unknown) => void;
  sale.mockReturnValueOnce(new Promise((resolve) => { finish = resolve; }));
  await scan("qr_A");
  await scan("100");
  await confirmSale();
  expect(button("ยกเลิก").disabled).toBe(true);
  await act(async () => { reader.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })); });
  await scan("qr_B");
  expect(dialog()?.textContent).toContain("qr_A");
  expect(lookup).toHaveBeenCalledTimes(1);
  await act(async () => finish({ ok: true, amount: 100, balance: 400 }));
  expect(document.body.textContent).toContain("ตัดเงินสำเร็จ");
});

it("sends the unit price shown in the cart", async () => {
  basket.mockResolvedValueOnce({ ok: true, amount: 12, balance: 488 });
  await scan("P-000001");
  await scan("qr_A");
  await confirmSale();
  expect(basket).toHaveBeenCalledWith(expect.objectContaining({ p_items: [{ product_id: "milk", qty: 1, price: 12 }] }));
});

it("checks the server despite an offline signal and retries only the catalogue on reconnect", async () => {
  await act(async () => { window.dispatchEvent(new Event("offline")); });
  await settle();
  expect(document.body.textContent).toContain("Milk");
  await scan("qr_A");
  await scan("100");
  expect(button("ยืนยัน").disabled).toBe(false);
  sale.mockRejectedValueOnce(new TypeError("Failed to fetch"));
  await confirmSale();
  expect(sale).toHaveBeenCalledTimes(1);
  await act(async () => { window.dispatchEvent(new Event("online")); });
  await settle();
  expect(rpc.mock.calls.at(-1)?.[0]).toBe("pos_boot");
  expect(sale).toHaveBeenCalledTimes(1);
});

it("offers a manual retry after losing the API without a transaction warning", async () => {
  rpc.mockResolvedValueOnce({ error: { message: "Failed to fetch" } });
  await act(async () => { window.dispatchEvent(new Event("offline")); });
  await settle();
  expect(document.body.textContent).toContain("เชื่อมต่อเซิร์ฟเวอร์ไม่ได้");
  expect(document.body.textContent).not.toContain("รายการนี้อาจยังไม่ถูกบันทึก");
  const retry = document.querySelector<HTMLButtonElement>('[role="alert"] button')!;
  await act(async () => retry.click());
  await settle();
  expect(document.body.textContent).toContain("Milk");
  expect(document.querySelector('[role="alert"]')).toBeNull();
});
