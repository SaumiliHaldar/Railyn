import { Navigate, NavLink, useParams } from "react-router-dom";
import { useUser } from "@clerk/clerk-react";
import { KeyRound, UserRound } from "lucide-react";
import { ProfileSettings, SecuritySettings } from "../components/AccountSettings";

const tabs = {
  profile: { label: "Profile", hint: "How you appear on Railyn and how we reach you.", icon: UserRound, Body: ProfileSettings },
  security: { label: "Security", hint: "Your password, signed-in devices and account removal.", icon: KeyRound, Body: SecuritySettings },
};
type Tab = keyof typeof tabs;

const Account = () => {
  const { tab } = useParams();
  const { user } = useUser();

  if (!tab || !(tab in tabs)) return <Navigate to="/account/profile" replace />;
  if (!user) return null;
  const { label, hint, Body } = tabs[tab as Tab];

  return (
    <div className="acc">
      <aside className="acc-side">
        <nav className="acc-nav" aria-label="Account settings">
          {(Object.keys(tabs) as Tab[]).map((key) => {
            const { label, icon: Icon } = tabs[key];
            return (
              <NavLink key={key} to={`/account/${key}`} className="acc-nav-link">
                <Icon size={17} /> {label}
              </NavLink>
            );
          })}
        </nav>
      </aside>

      <main className="acc-main">
        <header className="acc-head">
          <span>Account settings</span>
          <h1>{label}</h1>
          <p>{hint}</p>
        </header>
        <Body key={tab} />
      </main>
    </div>
  );
};

export default Account;
