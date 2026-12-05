import { useEffect, useRef } from "react";
import { createPortal } from "react-dom";
import { Link } from "react-router-dom";
import { useClerk, useUser } from "@clerk/clerk-react";
import { ChevronRight, LogOut, Settings, Ticket, X } from "lucide-react";

const rows = [
  { to: "/dashboard", icon: Ticket, label: "My Bookings", hint: "Tickets, cancellations & swaps" },
  { to: "/account/profile", icon: Settings, label: "Account settings", hint: "Profile, password & devices" },
];

// Quick account menu. Links close it via Navbar's navigation reset.
const ProfilePanel = ({ open, onClose }: { open: boolean; onClose: () => void }) => {
  const { user } = useUser();
  const { signOut } = useClerk();
  const panelRef = useRef<HTMLElement>(null);

  // Modal behaviour: rest of the app inert (focus trap + no clicks), focus in, focus back to the trigger on close.
  // Not <dialog>: its top layer would cover Clerk modals and the toasts.
  useEffect(() => {
    if (!open) return;
    const trigger = document.activeElement as HTMLElement | null;
    const root = document.getElementById("root");
    if (root) root.inert = true;
    panelRef.current?.focus();
    return () => {
      if (root) root.inert = false;
      trigger?.focus();
    };
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, onClose]);

  if (!user) return null;

  return createPortal(
    <>
      {open && <div className="drawer-overlay" onClick={onClose} />}
      <aside
        ref={panelRef}
        className={`profile-panel ${open ? "open" : ""}`}
        role="dialog"
        aria-modal="true"
        aria-label="Account"
        tabIndex={-1}
        inert={!open}
      >
        <header className="pp-head">
          <button type="button" className="pp-close" onClick={onClose} aria-label="Close account panel"><X size={20} /></button>
          <img src={user.imageUrl} alt="" className="pp-avatar" />
          <h2>{user.fullName || user.username || "Traveller"}</h2>
          <p>{user.primaryEmailAddress?.emailAddress}</p>
          {user.createdAt && (
            <span className="pp-badge">Member since {user.createdAt.toLocaleDateString(undefined, { month: "short", year: "numeric" })}</span>
          )}
        </header>

        <nav className="pp-body">
          {rows.map(({ to, icon: Icon, label, hint }) => (
            <Link key={to} to={to} className="pp-row">
              <span className="pp-icon"><Icon size={18} /></span>
              <span className="pp-text"><b>{label}</b><small>{hint}</small></span>
              <ChevronRight size={16} className="pp-chev" />
            </Link>
          ))}
        </nav>

        <footer className="pp-foot">
          <button type="button" className="pp-signout" onClick={() => signOut({ redirectUrl: "/" })}>
            <LogOut size={16} /> Sign out
          </button>
        </footer>
      </aside>
    </>,
    document.body,
  );
};

export default ProfilePanel;
