import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { ClerkProvider } from '@clerk/clerk-react'
import { ToastProvider } from './components/ui/toast-1'
import './index.css'
import logo from './assets/logo.png'
import App from './App.tsx'

const PUBLISHABLE_KEY = import.meta.env.VITE_CLERK_PUBLISHABLE_KEY

if (!PUBLISHABLE_KEY) {
  throw new Error("Missing Publishable Key")
}

// Railyn skin for every Clerk surface: the login/signup modal.
// Look: a boarding ticket — green rail on top, mint stub footer, soft forest glow.
const clerkAppearance = {
  layout: { logoImageUrl: logo, socialButtonsVariant: 'blockButton' },
  variables: {
    colorPrimary: '#1E6F2B',
    colorText: '#0f172a',
    colorTextSecondary: '#64748b',
    colorInputBackground: '#f8fafc',
    borderRadius: '14px',
    fontFamily: "'Inter', system-ui, sans-serif",
  },
  elements: {
    cardBox: {
      borderRadius: '24px', border: '1px solid #e2e8f0', borderTop: '6px solid #1E6F2B',
      boxShadow: '0 30px 60px -15px rgba(30,111,43,0.35)',
    },
    card: { boxShadow: 'none' },
    logoImage: { height: '44px' },
    headerTitle: { fontFamily: "'Outfit', sans-serif", fontWeight: 800, fontSize: '24px', letterSpacing: '-0.5px' },
    formButtonPrimary: {
      fontFamily: "'Outfit', sans-serif", fontWeight: 700, fontSize: '15px', textTransform: 'none',
      background: 'linear-gradient(135deg, #1E6F2B, #2D8A3F)', borderRadius: '100px',
      boxShadow: '0 8px 20px rgba(30,111,43,0.3)',
      '&:hover': { transform: 'translateY(-1px)', boxShadow: '0 12px 26px rgba(30,111,43,0.4)' },
    },
    socialButtonsBlockButton: { borderRadius: '100px', fontWeight: 600 },
    formFieldInput: { '&:focus': { borderColor: '#1E6F2B', boxShadow: '0 0 0 4px rgba(30,111,43,0.15)' } },
    footer: { background: '#F0F7F1' },
    footerActionLink: { color: '#1E6F2B', fontWeight: 800 },
    avatarBox: { border: '2px solid #1E6F2B' },
  },
} as const

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <ClerkProvider publishableKey={PUBLISHABLE_KEY} appearance={clerkAppearance}>
      <ToastProvider>
        <App />
      </ToastProvider>
    </ClerkProvider>
  </StrictMode>,
)
