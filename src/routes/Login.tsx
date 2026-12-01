import { motion } from "framer-motion";
import { lazy, Suspense, useEffect, useState } from "react";
import { clearSuspendedNotice, SignInBusyError, takeSuspendedNotice, useAuth } from "@/auth/AuthProvider";
import { Button, BuddhistDateSelect, Field, Input, PasswordInput, Spinner } from "@/components/ui";

const Iridescence = lazy(() => import("@/components/Iridescence/Iridescence"));

type Mode = "signin" | "reset";

const inputClass =
  "border-slate-600/20 bg-white/70 text-slate-700 shadow-inner placeholder:text-slate-500 focus-visible:border-slate-600/60";

export function Login() {
  const { signIn, resetPassword } = useAuth();
  const [mode, setMode] = useState<Mode>("signin");
  // Login is always dark, but html bg follows the app theme (--shell, light = #f2f2f7):
  // iOS bars/strips outside the fixed layer would show light. Force black while mounted.
  useEffect(() => {
    const els = [document.documentElement, document.body];
    const prev = els.map((e) => e.style.backgroundColor);
    for (const e of els) e.style.backgroundColor = "#000";
    return () => els.forEach((e, i) => (e.style.backgroundColor = prev[i] ?? ""));
  }, []);
  const [loginId, setLoginId] = useState("");
  const [password, setPassword] = useState("");
  const [nationalId, setNationalId] = useState("");
  const [dateOfBirth, setDateOfBirth] = useState("");
  const [error, setError] = useState<string | undefined>(takeSuspendedNotice);
  const [notice, setNotice] = useState<string>();
  const [busy, setBusy] = useState(false);
  useEffect(clearSuspendedNotice, []);

  function switchMode(next: Mode) {
    setMode(next);
    setError(undefined);
    setNotice(undefined);
    setPassword("");
  }

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setError(undefined);
    setNotice(undefined);
    setBusy(true);
    try {
      if (mode === "signin") {
        await signIn(loginId.trim(), password);
      } else {
        await resetPassword(loginId.trim(), nationalId.trim(), dateOfBirth, password);
        setNotice("ตั้งรหัสผ่านใหม่สำเร็จ เข้าสู่ระบบด้วยรหัสผ่านใหม่ได้เลย");
        switchMode("signin");
      }
    } catch (err) {
      // Sign-in is deliberately vague: a precise message tells an attacker
      // which half of the credential pair was right. Reset surfaces the
      // server's message (lockout / bad match) since there's no credential
      // pair to protect there.
      setError(
        mode === "signin"
          ? err instanceof SignInBusyError
            ? err.message
            : "รหัสผู้ใช้หรือรหัสผ่านไม่ถูกต้อง"
          : err instanceof Error
            ? err.message
            : "ตั้งรหัสผ่านใหม่ไม่สำเร็จ",
      );
    } finally {
      setBusy(false);
    }
  }

  return (
    // Login is always light-on-iridescence (dark ink on a bright shader); ignores app ThemeProvider.
    <div className="fixed inset-0 flex flex-col overflow-hidden overscroll-none bg-black shadow-[0_0_0_100vmax_#000]">
      <div className="pointer-events-none absolute inset-0" aria-hidden>
        <Suspense fallback={null}>
          <Iridescence
            color="#8099cc"
            brightness={1.5}
            amplitude={0.1}
            stir={0.5}
          />
        </Suspense>
      </div>

      <div className="relative z-10 flex flex-1 items-center justify-center px-5">
        <motion.div
          initial={{ opacity: 0, y: 16 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ duration: 0.35, ease: "easeOut" }}
          className="w-full max-w-sm"
        >
          <div className="mb-8 text-center">
            <div
              role="img"
              aria-label="Helix"
              className="mx-auto h-28 bg-[#4a5fb0] drop-shadow-[0_2px_8px_rgb(74_95_176/0.35)]"
              style={{
                aspectRatio: "1672 / 941",
                // logo.webp as a stencil: its alpha shape filled with the button colour
                maskImage: "url(/logo.webp)",
                WebkitMaskImage: "url(/logo.webp)",
                maskSize: "contain",
                WebkitMaskSize: "contain",
                maskRepeat: "no-repeat",
                WebkitMaskRepeat: "no-repeat",
                maskPosition: "center",
                WebkitMaskPosition: "center",
              }}
            />
            <p className="mt-2 text-sm font-medium text-[#3f529c]">Piyamitwittaya School Management System</p>
          </div>

          <div className="glass-panel space-y-4 rounded-2xl !border-white/70 !bg-white/60 p-5 text-slate-700 !shadow-[0_8px_32px_rgb(15_23_42/0.18),inset_0_1px_0_rgb(255_255_255/0.8)]">
            <form onSubmit={submit} className="space-y-4">
              <Field label="รหัสประจำตัว / เบอร์โทร">
                <Input
                  value={loginId}
                  onChange={(e) => setLoginId(e.target.value)}
                  autoComplete="username"
                  required
                  className={inputClass}
                />
              </Field>

              {mode === "reset" && (
                <>
                  <Field label="เลขบัตรประชาชน">
                    <Input
                      value={nationalId}
                      onChange={(e) => setNationalId(e.target.value)}
                      inputMode="numeric"
                      required
                      className={inputClass}
                    />
                  </Field>
                  <Field label="วันเดือนปีเกิด">
                    <BuddhistDateSelect
                      value={dateOfBirth}
                      onChange={setDateOfBirth}
                      required
                      className={inputClass}
                    />
                  </Field>
                </>
              )}

              <Field label={mode === "signin" ? "รหัสผ่าน" : "รหัสผ่านใหม่"}>
                <PasswordInput
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  autoComplete={mode === "signin" ? "current-password" : "new-password"}
                  required
                  minLength={mode === "reset" ? 8 : undefined}
                  className={inputClass}
                  iconClassName="text-slate-500 hover:text-slate-700"
                />
              </Field>

              {error && <p className="text-xs text-destructive">{error}</p>}
              {notice && <p className="text-xs text-success">{notice}</p>}

              <Button
                type="submit"
                size="lg"
                className="w-full bg-[#4a5fb0] text-white shadow-[0_4px_14px_rgb(74_95_176/0.4)] hover:bg-[#3f529c] active:bg-[#364789]"
                disabled={busy}
              >
                {busy ? <Spinner /> : mode === "signin" ? "เข้าสู่ระบบ" : "ตั้งรหัสผ่านใหม่"}
              </Button>
            </form>

            <button
              type="button"
              className="tappable w-full text-center text-sm font-medium text-[#3f529c] hover:text-[#364789] hover:underline"
              onClick={() => switchMode(mode === "signin" ? "reset" : "signin")}
            >
              {mode === "signin" ? "ลืมรหัสผ่าน?" : "กลับไปเข้าสู่ระบบ"}
            </button>
          </div>

          <p className="mt-6 text-center text-xs font-medium text-[#3f529c]">
            Designed & Developed by Team Adah tech.
          </p>
        </motion.div>
      </div>
    </div>
  );
}
