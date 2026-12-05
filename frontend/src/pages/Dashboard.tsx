import { useAuth, useUser } from "@clerk/clerk-react";
import {
  AlertCircle, 
  CheckCircle2, RefreshCw, X, Search
} from "lucide-react";
import { useState, useEffect, useMemo, useCallback } from "react";
import { motion, AnimatePresence } from "framer-motion";
import { useNavigate } from "react-router-dom";
import Ticket from "../components/Ticket";
import { formatDate } from "../utils/dateUtils";
import dashboardHero from "../assets/dashboard_hero.png";
import { useToast } from "../components/ui/toast-1";

const API_URL  = import.meta.env.VITE_API_URL;

const getDuration = (dep: string, arr: string, durationH?: number | null, durationM?: number | null) => {
  if (durationH != null && durationM != null) {
    return durationH > 0
      ? `${durationH}h ${durationM}m`
      : `${durationM}m`;
  }
  // Fallback: compute from departure/arrival times (for older records)
  if (!dep || !arr) return '';
  const [h1, m1] = dep.split(':').map(Number);
  const [h2, m2] = arr.split(':').map(Number);
  if (isNaN(h1) || isNaN(h2)) return '';
  let mins = (h2 * 60 + m2) - (h1 * 60 + m1);
  if (mins < 0) mins += 24 * 60;
  const h = Math.floor(mins / 60);
  const m = mins % 60;
  return `${h}h ${m}m`;
};

/* ─── Framer variants ────────────────────────────────────────── */
const listVariants = {
  hidden: { opacity: 0 },
  show:   { opacity: 1, transition: { staggerChildren: 0.08 } },
};
const cardVariants = {
  hidden: { opacity: 0, y: 20 },
  show:   { opacity: 1, y: 0  },
};

const Dashboard = () => {
  const { getToken }  = useAuth();
  const { user }      = useUser();
  const navigate      = useNavigate();
  const { showToast } = useToast();

  const [bookings,       setBookings]       = useState<any[]>([]);
  const [loading,        setLoading]        = useState(true);
  const [notifications,  setNotifications]  = useState<any[]>([]);
  const [selectedBooking,setSelectedBooking]= useState<any>(null);
  const [searchQuery,    setSearchQuery]    = useState("");
  const [activeFilter,   setActiveFilter]   = useState("ALL");
  const [searchLoading,  setSearchLoading]  = useState(false);
  const [searchError,    setSearchError]    = useState("");
  const [showConfirm,    setShowConfirm]    = useState<{ title: string, message: string, onConfirm: () => void } | null>(null);
  const [cancelTarget,   setCancelTarget]   = useState<any>(null);
  const [paxToCancel,    setPaxToCancel]    = useState<string[]>([]);
  const now = useMemo(() => new Date(), []);

  const handleBookAgain = (b: any) => {
    const params = new URLSearchParams({
      from: b.from_stn,
      to: b.to_stn,
      date: new Date().toISOString().split('T')[0] // Default to today for fresh booking
    });
    navigate(`/trains?${params.toString()}`);
  };

  const filteredBookings = useMemo(() => {
    return bookings.filter(b => {
      const q = searchQuery.toLowerCase();
      const matchesSearch = 
        b.pnr?.toLowerCase().includes(q) ||
        b.train_name?.toLowerCase().includes(q) ||
        b.train_number?.toLowerCase().includes(q) ||
        b.from_stn?.toLowerCase().includes(q) ||
        b.to_stn?.toLowerCase().includes(q);
      
      const matchesFilter = 
        activeFilter === "ALL" || 
        (activeFilter === "CNF" && b.status === "CNF") ||
        (activeFilter === "WL"  && b.status === "WL") ||
        (activeFilter === "CANCELLED" && (b.status === "CANCELLED" || b.status === "CANCELLED_SWAPPED"));

      return matchesSearch && matchesFilter;
    });
  }, [bookings, searchQuery, activeFilter]);

  const fetchBookings = useCallback(async () => {
    try {
      const token = await getToken();
      const res   = await fetch(`${API_URL}/my_bookings`, {
        headers: { Authorization: `Bearer ${token}` },
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = await res.json();
      setBookings(data.bookings ?? []);
    } catch (e) {
      console.error(e);
      showToast("Couldn't load your bookings. Check your connection and refresh.", "error");
    } finally {
      setLoading(false);
    }
  }, [getToken, showToast]);

  useEffect(() => { if (user) fetchBookings(); }, [user, fetchBookings]);

  // Live alerts over our own authenticated SSE stream (/events). EventSource can't send the
  // Bearer token, so read the stream with fetch. Reconnects 5s after a drop.
  useEffect(() => {
    if (!user) return;
    const ctrl = new AbortController();
    let retry: ReturnType<typeof setTimeout>;
    const connect = async () => {
      try {
        const res = await fetch(`${API_URL}/events`, { headers: { Authorization: `Bearer ${await getToken()}` }, signal: ctrl.signal });
        if (!res.ok || !res.body) throw new Error(String(res.status));
        const reader = res.body.pipeThrough(new TextDecoderStream()).getReader();
        let buf = "";
        for (;;) {
          const { value, done } = await reader.read();
          if (done) break;
          const events = (buf += value).split("\n\n");
          buf = events.pop()!;
          for (const ev of events) {
            if (!ev.startsWith("data: ")) continue; // ": ping" keep-alives
            const payload = JSON.parse(ev.slice(6));
            setNotifications(prev => [...prev, { ...payload, id: Date.now() + Math.random() }]);
            if (payload.kind === "notify") fetchBookings();
          }
        }
      } catch { /* aborted or network drop */ }
      if (!ctrl.signal.aborted) retry = setTimeout(connect, 5000);
    };
    connect();
    return () => { ctrl.abort(); clearTimeout(retry); };
  }, [user, getToken, fetchBookings]);

  const handleCancelInit = (booking: any) => {
    setCancelTarget(booking);
    setPaxToCancel([]);
  };

  const handleConfirmCancel = async () => {
    if (paxToCancel.length === 0) return;
    setShowConfirm({
      title: "Confirm Cancellation",
      message: `Cancel ${paxToCancel.length} passenger(s)? This cannot be undone.`,
      onConfirm: async () => {
        const token = await getToken();
        await fetch(`${API_URL}/cancel_tkt`, {
          method: "POST",
          headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
          body: JSON.stringify({ booking_id: cancelTarget._id, passenger_names: paxToCancel }),
        });
        setCancelTarget(null);
        fetchBookings();
      }
    });
  };

  const handleSwap = async (n: any) => {
    const token = await getToken();
    await fetch(`${API_URL}${n.action_endpoint}`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
      body: JSON.stringify(n.payload),
    });
    setNotifications(prev => prev.filter(x => x.id !== n.id));
    fetchBookings();
  };

  const handleSearch = async (val: string) => {
    setSearchQuery(val);
    setSearchError("");
    if (val.length === 10 && /^\d+$/.test(val)) {
      if (bookings.find(b => b.pnr === val)) return; 
      setSearchLoading(true);
      try {
        const token = await getToken();
        const res   = await fetch(`${API_URL}/pnr_status/${val}`, {
          headers: { Authorization: `Bearer ${token}` },
        });
        const data = await res.json();
        if (res.ok && data.booking) setSelectedBooking(data.booking);
        else setSearchError("PNR not found.");
      } catch {
        setSearchError("Search failed.");
      } finally {
        setSearchLoading(false);
      }
    }
  };

  if (loading) return (
    <div className="dashboard-wrapper">
      <section className="dashboard-hero-panoramic">
        <div className="panoramic-wrapper skeleton" style={{ background: 'var(--bg-section)', display: 'flex', flexDirection: 'column', justifyContent: 'center' }}>
          <div className="panoramic-content">
            <div className="skeleton-box" style={{ width: '100px', height: '24px', borderRadius: '100px', marginBottom: '16px', background: '#e2e8f0' }} />
            <div className="skeleton-box" style={{ width: '280px', height: '42px', marginBottom: '12px', background: '#e2e8f0' }} />
            <div className="skeleton-box" style={{ width: '200px', height: '20px', background: '#e2e8f0' }} />
          </div>
        </div>
      </section>
      <div className="dashboard-container" style={{ marginTop: 0 }}>
        <div className="booking-list" style={{ padding: '0 20px' }}>
          {[1, 2, 3].map(i => (
            <div key={i} className="skeleton-card" style={{ height: '200px', borderRadius: '28px' }} />
          ))}
        </div>
      </div>
    </div>
  );

  return (
    <div className="dashboard-wrapper">
      <div className="notification-stack">
        <AnimatePresence>
          {notifications.map(n => (
            <motion.div key={n.id} initial={{ opacity: 0, x: 40 }} animate={{ opacity: 1, x: 0 }} exit={{ opacity: 0, scale: 0.8 }} className="smart-toast">
              <div className="toast-header">
                {n.action_prompt ? <AlertCircle size={18} color="#fbbf24" /> : <CheckCircle2 size={18} color="#4ade80" />}
                <span>Smart Assist</span>
                <button type="button" aria-label="Close notification" onClick={() => setNotifications(p => p.filter(x => x.id !== n.id))}><X size={14} /></button>
              </div>
              <div className="toast-body">
                <h4>{n.title}</h4>
                <p>{n.message}</p>
                {n.action_prompt && (
                  <div className="toast-actions">
                    <button type="button" className="btn-swap" onClick={() => handleSwap(n)}><RefreshCw size={13} /> Swap Now</button>
                  </div>
                )}
              </div>
            </motion.div>
          ))}
        </AnimatePresence>
      </div>

      <section className="dashboard-hero-panoramic">
        <div className="panoramic-wrapper">
          <motion.div 
            initial={{ scale: 1.1, opacity: 0 }}
            animate={{ scale: 1, opacity: 1 }}
            transition={{ duration: 1.2, ease: "easeOut" }}
            className="panoramic-img"
            style={{ backgroundImage: `url(${dashboardHero})` }}
          />
          <div className="panoramic-overlay" style={{ background: 'linear-gradient(to bottom, rgba(0,0,0,0.3), rgba(0,0,0,0.7))' }} />
          <div className="panoramic-content" style={{ paddingBottom: '40px' }}>
            <motion.div 
              initial={{ opacity: 0, y: 20 }}
              animate={{ opacity: 1, y: 0 }}
              transition={{ delay: 0.3 }}
              className="glass-badge"
            >
              Travel Dashboard
            </motion.div>
            <motion.h1 
              initial={{ opacity: 0, y: 20 }}
              animate={{ opacity: 1, y: 0 }}
              transition={{ delay: 0.4 }}
              className="panoramic-title"
            >
              Welcome back, {user?.firstName}
            </motion.h1>
            <motion.p 
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              transition={{ delay: 0.5 }}
              className="panoramic-subtitle"
            >
              Manage your bookings and track your journey in real-time.
            </motion.p>
          </div>
        </div>
      </section>

      <div className="dashboard-container" style={{ marginTop: '-60px', position: 'relative', zIndex: 30 }}>
        {/* Floating Search & Filter Bar */}
        <motion.div 
          initial={{ opacity: 0, y: 20 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ delay: 0.6 }}
          className="dashboard-controls-floating"
        >
          <div className="smart-search-wrapper">
            <input
              type="text"
              placeholder="Search by PNR, Train or Station..."
              value={searchQuery}
              onChange={e => handleSearch(e.target.value)}
              className="smart-search-bar"
              aria-label="Search by PNR, Train or Station"
            />
            <Search size={18} className="search-main-icon" />
            {searchLoading && <div className="pnr-indicator" style={{ background: 'transparent', boxShadow: 'none' }}><div className="search-spinner" /></div>}
            {searchQuery && !searchLoading && (
              <button
                type="button"
                aria-label="Clear search query"
                className="pnr-indicator"
                style={{ background: 'transparent', cursor: 'pointer', color: 'var(--text-muted)', border: 'none', padding: 0, display: 'flex', alignItems: 'center', justifyContent: 'center' }}
                onClick={() => setSearchQuery("")}
              >
                <X size={16} />
              </button>
            )}
          </div>

          <div className="filter-pill-group">
            {['All', 'Confirmed', 'Waiting', 'Cancelled'].map((label, idx) => {
              const val = ['ALL', 'CNF', 'WL', 'CANCELLED'][idx];
              return (
                <button
                  key={val}
                  type="button"
                  className={`filter-pill ${activeFilter === val ? 'active' : ''}`}
                  onClick={() => setActiveFilter(val)}
                >
                  {label}
                </button>
              );
            })}
          </div>
        </motion.div>

        {searchError && (
          <motion.div className="search-error" initial={{ opacity: 0 }} animate={{ opacity: 1 }} style={{ marginTop: 16, display: 'flex', alignItems: 'center', gap: 8, color: '#ef4444', fontSize: '13px', fontWeight: 600 }}>
            <AlertCircle size={14} /> {searchError}
          </motion.div>
        )}


        <div className="booking-list" style={{ marginTop: '20px' }}>
          {filteredBookings.length === 0 ? (
            <div className="empty-state" style={{ padding: '80px 20px', textAlign: 'center', background: 'white', borderRadius: '32px', border: '1px dashed #e2e8f0' }}>
              <div style={{ width: '80px', height: '80px', background: 'var(--bg-section)', borderRadius: '50%', display: 'flex', alignItems: 'center', justifyContent: 'center', margin: '0 auto 24px' }}>
                <Search size={32} style={{ color: 'var(--primary)', opacity: 0.5 }} />
              </div>
              <h3 style={{ fontSize: '20px', fontWeight: 800, marginBottom: '8px' }}>No journeys found</h3>
              <p style={{ color: 'var(--text-muted)', maxWidth: '300px', margin: '0 auto 24px', fontSize: '14px' }}>
                We couldn't find any bookings matching your current filters or search query.
              </p>
              <button type="button" className="btn btn-primary" onClick={() => { setSearchQuery(""); setActiveFilter("ALL"); }}>
                Clear all filters
              </button>
            </div>
          ) : (
            <motion.div variants={listVariants} initial="hidden" animate="show" style={{ display: 'flex', flexDirection: 'column', gap: '20px' }}>
              <AnimatePresence mode='popLayout'>
                {filteredBookings.map(b => (
                  <motion.div key={b._id} layout variants={cardVariants} exit={{ opacity: 0, scale: 0.98 }} className={`ticket-card ${(b.status === "CANCELLED" || b.status === "CANCELLED_SWAPPED") ? "cancelled" : "completed"}`}>
                    <div className="ticket-content">
                      <div className="ticket-header-row">
                        <div className="ticket-badge" data-status={b.status === "CANCELLED_SWAPPED" ? "CANCELLED" : b.status} title={b.status === "CANCELLED_SWAPPED" ? "CANCELLED" : b.status}>
                          {b.status?.startsWith("CANCELLED") ? "CAN" : (b.status || 'RES')}
                        </div>
                        <div className="ticket-pnr">PNR: <strong>{b.pnr}</strong></div>
                      </div>
                      
                      <div className="tk-train">
                        <div>
                          <span className="tk-label">Train</span>
                          <b>{b.train_number} · {b.train_name}</b>
                        </div>
                        <div className="tk-right">
                          <span className="tk-label">Journey</span>
                          <b>{b.travel_date ? formatDate(b.travel_date) : '—'}</b>
                          {b.class_type && <small>{b.class_type}</small>}
                        </div>
                      </div>

                      <div className="tk-route">
                        <div className="tk-stop"><b>{b.departure?.slice(0, 5) || '--:--'}</b><span>{b.from_stn}</span></div>
                        <div className="tk-line"><span>{getDuration(b.departure, b.arrival, b.duration_h, b.duration_m)}</span></div>
                        <div className="tk-stop tk-right"><b>{b.arrival?.slice(0, 5) || '--:--'}</b><span>{b.to_stn}</span></div>
                      </div>
                    </div>
                    
                    <div className="ticket-divider"></div>
                    
                    <div className="ticket-actions">
                      {b.status !== "CANCELLED" && b.status !== "CANCELLED_SWAPPED" && new Date(b.travel_date) > now ? (
                        <button type="button" className="action-btn" onClick={() => handleCancelInit(b)}>Cancel</button>
                      ) : (
                        <button type="button" className="action-btn" onClick={() => handleBookAgain(b)}>Book Again</button>
                      )}
                      <div className="action-sep"></div>
                      <button type="button" className="action-btn" onClick={() => setSelectedBooking(b)}>View Details</button>
                    </div>
                  </motion.div>
                ))}
              </AnimatePresence>
            </motion.div>
          )}
          </div>
        </div>

      {/* Confirmation Modal */}
      <AnimatePresence>
        {showConfirm && (
          <div className="modal-overlay" role="presentation" onClick={() => setShowConfirm(null)}>
            <motion.div className="confirm-dialog-card" initial={{ opacity: 0, scale: 0.95 }} animate={{ opacity: 1, scale: 1 }} exit={{ opacity: 0, scale: 0.95 }} onClick={e => e.stopPropagation()}>
              <h3>{showConfirm.title}</h3>
              <p>{showConfirm.message}</p>
              <div className="dialog-actions">
                <button type="button" className="btn-secondary-outline" onClick={() => setShowConfirm(null)}>Dismiss</button>
                <button type="button" className="btn-danger-confirm" onClick={() => { showConfirm.onConfirm(); setShowConfirm(null); }}>Proceed</button>
              </div>
            </motion.div>
          </div>
        )}
      </AnimatePresence>

      {/* Details Modal */}
      <AnimatePresence>
        {selectedBooking && (
          <div className="modal-overlay" role="presentation" onClick={() => setSelectedBooking(null)}>
            <motion.div className="booking-modal" style={{ background: 'transparent', boxShadow: 'none', padding: 0 }} initial={{ opacity: 0, y: 20 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0, scale: 0.95 }} onClick={e => e.stopPropagation()}>
              <Ticket 
                pnr={selectedBooking.pnr}
                trainName={selectedBooking.train_name}
                trainNumber={selectedBooking.train_number}
                fromStn={selectedBooking.from_stn}
                toStn={selectedBooking.to_stn}
                departureTime={selectedBooking.departure}
                arrivalTime={selectedBooking.arrival}
                date={selectedBooking.travel_date}
                classType={selectedBooking.class_type}
                status={selectedBooking.status}
                passengers={selectedBooking.passengers || []}
                duration={getDuration(selectedBooking.departure, selectedBooking.arrival, selectedBooking.duration_h, selectedBooking.duration_m)}
              />
              <button type="button" className="btn btn-primary" style={{ width: '100%', marginTop: 16 }} onClick={() => setSelectedBooking(null)}>Close</button>
            </motion.div>
          </div>
        )}

        {/* Cancellation Selection */}
        {cancelTarget && !showConfirm && (
          <div className="modal-overlay" role="presentation" onClick={() => setCancelTarget(null)}>
            <motion.div className="booking-modal" initial={{ opacity: 0, scale: 0.9 }} animate={{ opacity: 1, scale: 1 }} exit={{ opacity: 0 }} onClick={e => e.stopPropagation()} style={{ padding: 24 }}>
              <h3>Cancel Trip</h3>
              <div style={{ display: 'flex', flexDirection: 'column', gap: 12, margin: '20px 0' }}>
                {(cancelTarget.passengers || []).map((p: any) => (
                  <label key={p.name} style={{ display: 'flex', justifyContent: 'space-between', padding: 12, border: '1px solid #eee', borderRadius: 12, opacity: p.status === 'CAN' ? 0.5 : 1 }}>
                    <div style={{ display: 'flex', gap: 12 }}>
                      <input
                        type="checkbox"
                        disabled={p.status === 'CAN'}
                        checked={paxToCancel.includes(p.name)}
                        onChange={() => setPaxToCancel(prev => prev.includes(p.name) ? prev.filter(n => n !== p.name) : [...prev, p.name])}
                        aria-label={`Select ${p.name} for cancellation`}
                      />
                      <span style={{ fontWeight: 700 }}>{p.name}</span>
                    </div>
                    <span style={{ fontSize: '12px', fontWeight: 800 }}>{p.status}</span>
                  </label>
                ))}
              </div>
              <div style={{ display: 'flex', gap: 12 }}>
                <button type="button" className="btn btn-outline" onClick={() => setCancelTarget(null)} style={{ flex: 1 }}>Back</button>
                <button type="button" className="btn btn-primary" style={{ flex: 1, background: '#ef4444', borderColor: '#ef4444' }} onClick={handleConfirmCancel} disabled={paxToCancel.length === 0}>Cancel Selected</button>
              </div>
            </motion.div>
          </div>
        )}
      </AnimatePresence>
    </div>
  );
};

export default Dashboard;
