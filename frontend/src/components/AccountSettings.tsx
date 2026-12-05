import { useEffect, useState } from "react";
import { useClerk, useReverification, useUser } from "@clerk/clerk-react";
import { isReverificationCancelledError } from "@clerk/clerk-react/errors";
import { useNavigate } from "react-router-dom";
import { Laptop, Link2, Plus, Smartphone, Trash2 } from "lucide-react";
import { FaGoogle } from "react-icons/fa";
import { useToast } from "./ui/toast-1";

// Resource types derived from useUser, so no extra @clerk/types dependency.
type ClerkUser = NonNullable<ReturnType<typeof useUser>["user"]>;
type EmailAddressResource = Awaited<ReturnType<ClerkUser["createEmailAddress"]>>;
type SessionWithActivitiesResource = Awaited<ReturnType<ClerkUser["getSessions"]>>[number];

// Clerk API errors carry a human message in errors[0].longMessage.
const errMsg = (e: unknown) =>
  (e as { errors?: { longMessage?: string; message?: string }[] })?.errors?.[0]?.longMessage ||
  (e as { errors?: { message?: string }[] })?.errors?.[0]?.message ||
  "Something went wrong. Please try again.";

// One busy flag per screen + toast on success/failure.
const useRunner = () => {
  const { showToast } = useToast();
  const [busy, setBusy] = useState(false);
  // Clerk wants fresh verification for sensitive actions (revoke device, remove email, delete…): prompt, then retry.
  const reverify = useReverification((fn: () => Promise<unknown>) => fn());
  const run = async (fn: () => Promise<unknown>, ok?: string) => {
    setBusy(true);
    try {
      await reverify(fn);
      if (ok) showToast(ok, "success");
      return true;
    } catch (e) {
      if (isReverificationCancelledError(e)) showToast("Verification cancelled — nothing was changed.", "info");
      else showToast(errMsg(e), "error");
      return false;
    } finally {
      setBusy(false);
    }
  };
  return { busy, run };
};

// One settings section: heading, optional note (only when it tells the user something), controls below.
const Row = ({ title, desc, children }: { title: string; desc?: string; children: React.ReactNode }) => (
  <section className="set-row">
    <div className="set-label">
      <h3>{title}</h3>
      {desc && <p>{desc}</p>}
    </div>
    <div className="set-control">{children}</div>
  </section>
);

export const ProfileSettings = () => {
  const { user } = useUser();
  const { busy, run } = useRunner();
  const [first, setFirst] = useState(user?.firstName ?? "");
  const [last, setLast] = useState(user?.lastName ?? "");
  const [newEmail, setNewEmail] = useState("");
  const [pending, setPending] = useState<EmailAddressResource | null>(null);
  const [code, setCode] = useState("");
  const [adding, setAdding] = useState(false);
  // Sensitive calls: Clerk asks the user to re-confirm identity first when step-up is enabled.

  if (!user) return null;
  const nameChanged = first !== (user.firstName ?? "") || last !== (user.lastName ?? "");
  const hasGoogle = user.externalAccounts.some((a) => a.provider === "google");
  // Unlinking the only sign-in method would lock the user out.
  const canUnlink = user.passwordEnabled || user.externalAccounts.length > 1;

  const addEmail = () =>
    run(async () => {
      const email = await user.createEmailAddress({ email: newEmail.trim() });
      await email.prepareVerification({ strategy: "email_code" });
      setPending(email);
    }, "Code sent — check your inbox.");

  const verifyEmail = () =>
    run(async () => {
      await pending!.attemptVerification({ code: code.trim() });
      await user.reload();
      setPending(null);
      setAdding(false);
      setNewEmail("");
      setCode("");
    }, "Email verified and added.");

  const linkGoogle = () =>
    run(async () => {
      const acc = await user.createExternalAccount({ strategy: "oauth_google", redirectUrl: window.location.href });
      const url = acc.verification?.externalVerificationRedirectURL;
      if (url) window.location.href = url.toString();
    });

  return (
    <div className="set-list">
      <Row title="Photo">
        <div className="set-photo">
          <img src={user.imageUrl} alt="" />
          <label className={`set-btn set-btn-ghost ${busy ? "is-disabled" : ""}`}>
            Change photo
            <input
              type="file"
              accept="image/*"
              hidden
              disabled={busy}
              onChange={(e) => {
                const file = e.target.files?.[0];
                if (file) run(() => user.setProfileImage({ file }), "Photo updated.");
              }}
            />
          </label>
        </div>
      </Row>

      <Row title="Name">
        <div className="set-fields">
          <label className="set-field">
            <span>First name</span>
            <input className="set-input" value={first} onChange={(e) => setFirst(e.target.value)} />
          </label>
          <label className="set-field">
            <span>Last name</span>
            <input className="set-input" value={last} onChange={(e) => setLast(e.target.value)} />
          </label>
        </div>
        {nameChanged && (
          <div className="set-actions">
            <button type="button" className="set-btn set-btn-ghost" disabled={busy}
              onClick={() => { setFirst(user.firstName ?? ""); setLast(user.lastName ?? ""); }}>
              Cancel
            </button>
            <button type="button" className="set-btn" disabled={busy}
              onClick={() => run(() => user.update({ firstName: first.trim(), lastName: last.trim() }), "Name saved.")}>
              Save changes
            </button>
          </div>
        )}
      </Row>

      <Row title="Email addresses" desc="Tickets and alerts go to your primary email.">
        <ul className="set-items">
          {user.emailAddresses.map((em) => {
            const primary = em.id === user.primaryEmailAddressId;
            return (
              <li key={em.id} className="set-item">
                <span className="set-item-main">{em.emailAddress}</span>
                {primary ? (
                  <span className="set-badge">Primary</span>
                ) : (
                  <>
                    <button type="button" className="set-link" disabled={busy}
                      onClick={() => run(() => user.update({ primaryEmailAddressId: em.id }), "Primary email changed.")}>
                      Make primary
                    </button>
                    <button type="button" className="set-icon-btn" aria-label={`Remove ${em.emailAddress}`} disabled={busy}
                      onClick={() => run(() => em.destroy(), "Email removed.")}>
                      <Trash2 size={15} />
                    </button>
                  </>
                )}
              </li>
            );
          })}
        </ul>
        {pending ? (
          <div className="set-inline">
            <input className="set-input" inputMode="numeric" maxLength={6} placeholder={`6-digit code sent to ${pending.emailAddress}`}
              value={code} onChange={(e) => setCode(e.target.value)} />
            <button type="button" className="set-btn" disabled={busy || code.trim().length < 6} onClick={verifyEmail}>Verify</button>
          </div>
        ) : adding ? (
          <div className="set-inline">
            <input className="set-input" type="email" autoFocus placeholder="name@example.com" value={newEmail} onChange={(e) => setNewEmail(e.target.value)} />
            <button type="button" className="set-btn set-btn-ghost" onClick={() => { setAdding(false); setNewEmail(""); }}>Cancel</button>
            <button type="button" className="set-btn" disabled={busy || !newEmail.includes("@")} onClick={addEmail}>Send code</button>
          </div>
        ) : (
          <button type="button" className="set-link set-add" onClick={() => setAdding(true)}><Plus size={15} /> Add email</button>
        )}
      </Row>

      <Row title="Connected accounts">
        <ul className="set-items">
          {user.externalAccounts.map((acc) => (
            <li key={acc.id} className="set-item">
              <span className="set-item-icon">{acc.provider === "google" ? <FaGoogle size={15} /> : <Link2 size={15} />}</span>
              <span className="set-item-main">
                <b>{acc.provider.charAt(0).toUpperCase() + acc.provider.slice(1)}</b>
                <small>{acc.emailAddress}</small>
              </span>
              <button type="button" className="set-btn set-btn-ghost set-btn-sm" disabled={busy || !canUnlink}
                title={canUnlink ? undefined : "Set a password first — this is your only way to sign in."}
                onClick={() => run(() => acc.destroy(), "Account unlinked.")}>
                Unlink
              </button>
            </li>
          ))}
        </ul>
        {!canUnlink && <small className="set-hint">To unlink, first set a password in Security — otherwise you couldn’t sign in.</small>}
        {!hasGoogle && (
          <button type="button" className="set-btn set-btn-ghost" disabled={busy} onClick={linkGoogle}><FaGoogle size={14} /> Connect Google</button>
        )}
      </Row>
    </div>
  );
};

export const SecuritySettings = () => {
  const { user } = useUser();
  const { session } = useClerk();
  const navigate = useNavigate();
  const { busy, run } = useRunner();
  const [current, setCurrent] = useState("");
  const [next, setNext] = useState("");
  const [sessions, setSessions] = useState<SessionWithActivitiesResource[]>([]);
  const [confirm, setConfirm] = useState("");

  useEffect(() => {
    user?.getSessions().then(setSessions).catch(() => setSessions([]));
  }, [user]);

  if (!user) return null;

  const savePassword = async () => {
    const ok = await run(
      () => user.updatePassword({ ...(user.passwordEnabled && { currentPassword: current }), newPassword: next, signOutOfOtherSessions: true }),
      user.passwordEnabled ? "Password changed. Other devices signed out." : "Password set.",
    );
    if (ok) { setCurrent(""); setNext(""); }
  };

  return (
    <>
      <div className="set-list">
        <Row
          title="Password"
          desc={user.passwordEnabled ? "Changing it signs you out on your other devices." : "You sign in with Google. Add a password to sign in with email too."}
        >
          <div className="set-fields set-fields-stack">
            {user.passwordEnabled && (
              <label className="set-field">
                <span>Current password</span>
                <input className="set-input" type="password" autoComplete="current-password" value={current} onChange={(e) => setCurrent(e.target.value)} />
              </label>
            )}
            <label className="set-field">
              <span>New password</span>
              <input className="set-input" type="password" autoComplete="new-password" placeholder="At least 8 characters" value={next} onChange={(e) => setNext(e.target.value)} />
            </label>
          </div>
          <div className="set-actions">
            <button type="button" className="set-btn" disabled={busy || next.length < 8 || (user.passwordEnabled && !current)} onClick={savePassword}>
              {user.passwordEnabled ? "Update password" : "Set password"}
            </button>
          </div>
        </Row>

        <Row title="Signed-in devices">
          <ul className="set-items">
            {sessions.map((s) => {
              const a = s.latestActivity;
              const here = s.id === session?.id;
              return (
                <li key={s.id} className="set-item">
                  <span className="set-item-icon">{a?.isMobile ? <Smartphone size={16} /> : <Laptop size={16} />}</span>
                  <span className="set-item-main">
                    <b>{a?.browserName || "Browser"}{a?.deviceType ? ` on ${a.deviceType}` : ""}</b>
                    <small>{[a?.city, a?.country].filter(Boolean).join(", ") || "Unknown location"} · {s.lastActiveAt.toLocaleString()}</small>
                  </span>
                  {here ? (
                    <span className="set-badge">This device</span>
                  ) : (
                    <button type="button" className="set-btn set-btn-ghost set-btn-sm" disabled={busy}
                      onClick={() => run(async () => { await s.revoke(); setSessions((all) => all.filter((x) => x.id !== s.id)); }, "Device signed out.")}>
                      Sign out
                    </button>
                  )}
                </li>
              );
            })}
          </ul>
        </Row>
      </div>

      {user.deleteSelfEnabled && (
        <section className="set-danger">
          <div className="set-label">
            <h3>Delete account</h3>
            <p>Permanently removes your Railyn account and sign-in. This can’t be undone. Type <b>DELETE</b> to confirm.</p>
          </div>
          <div className="set-inline">
            <input className="set-input" placeholder="DELETE" value={confirm} onChange={(e) => setConfirm(e.target.value)} />
            <button type="button" className="set-btn set-btn-danger" disabled={busy || confirm !== "DELETE"}
              onClick={async () => { if (await run(() => user.delete(), "Account deleted.")) navigate("/"); }}>
              Delete account
            </button>
          </div>
        </section>
      )}
    </>
  );
};
