import { motion } from "framer-motion";
import railynHero from "../assets/railyn_hero.png";

const About = () => {
  const containerVariants = {
    hidden: { opacity: 0 },
    visible: {
      opacity: 1,
      transition: {
        staggerChildren: 0.15
      }
    }
  };

  const itemVariants = {
    hidden: { y: 20, opacity: 0 },
    visible: {
      y: 0,
      opacity: 1,
      transition: {
        type: "spring" as const,
        stiffness: 120,
        damping: 18
      }
    }
  };

  return (
    <div className="about-page">
      {/* Hero Header */}
      <section className="about-hero" style={{ position: "relative", overflow: "hidden" }}>
        {/* Background image */}
        <motion.img
          src={railynHero}
          alt=""
          aria-hidden="true"
          initial={{ scale: 1.06, opacity: 0 }}
          animate={{ scale: 1, opacity: 1 }}
          transition={{ duration: 1.2, ease: "easeOut" }}
          style={{
            position: "absolute",
            inset: 0,
            width: "100%",
            height: "100%",
            objectFit: "cover",
            objectPosition: "center",
            zIndex: 0,
            pointerEvents: "none",
            userSelect: "none"
          }}
        />
        {/* Gradient overlay so text stays readable */}
        <div style={{
          position: "absolute",
          inset: 0,
          background: "linear-gradient(to bottom, rgba(255,255,255,0.45) 0%, rgba(240,247,241,0.62) 100%)",
          zIndex: 1,
          pointerEvents: "none"
        }} />
        {/* Content sits above the image */}
        <div style={{ position: "relative", zIndex: 2 }}>
          <motion.h1
            initial={{ y: -15, opacity: 0 }}
            animate={{ y: 0, opacity: 1 }}
            transition={{ delay: 0.05 }}
          >
            Redefining Train Reservations
          </motion.h1>
          <motion.p
            initial={{ y: 15, opacity: 0 }}
            animate={{ y: 0, opacity: 1 }}
            transition={{ delay: 0.1 }}
            style={{ color: "#1e293b" }}
          >
            A high-performance booking platform designed for speed, security, and live trip tracking.
          </motion.p>
        </div>
      </section>

      {/* Pillars Section */}
      <section className="about-section">
        <div className="section-header">
          <h2>Our Core Focus</h2>
          <p>Safety, Security, and Punctuality drive our operational philosophy.</p>
        </div>

        <motion.div 
          variants={containerVariants}
          initial="hidden"
          whileInView="visible"
          viewport={{ once: true, margin: "-100px" }}
          className="pillar-grid"
        >
          {/* Safety Pillar */}
          <motion.div variants={itemVariants} className="pillar-card">
            <div className="pillar-icon-wrapper" style={{ fontFamily: "var(--heading)", fontWeight: 900, fontSize: "24px" }}>
              01
            </div>
            <h3>Safety</h3>
            <p>
              Seat counts change under a single lock, so the same berth is never sold twice, even when bookings arrive at once.
            </p>
          </motion.div>

          {/* Security Pillar */}
          <motion.div variants={itemVariants} className="pillar-card">
            <div className="pillar-icon-wrapper" style={{ fontFamily: "var(--heading)", fontWeight: 900, fontSize: "24px" }}>
              02
            </div>
            <h3>Security</h3>
            <p>
              Clerk sign-in, a verified token on every API call, and Razorpay payments checked by signature before a ticket is issued.
            </p>
          </motion.div>

          {/* Punctuality Pillar */}
          <motion.div variants={itemVariants} className="pillar-card">
            <div className="pillar-icon-wrapper" style={{ fontFamily: "var(--heading)", fontWeight: 900, fontSize: "24px" }}>
              03
            </div>
            <h3>Punctuality</h3>
            <p>
              Delays and waitlist upgrades reach you instantly as live alerts.
            </p>
          </motion.div>
        </motion.div>
      </section>

      {/* Advanced Technology Section */}
      <section className="about-section about-section-dark">
        <div className="features-showcase-grid">
          <motion.div 
            initial={{ x: -30, opacity: 0 }}
            whileInView={{ x: 0, opacity: 1 }}
            viewport={{ once: true }}
            transition={{ type: "spring", stiffness: 80 }}
            className="showcase-content"
          >
            <div style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>
              <span className="about-hero-badge" style={{ alignSelf: 'flex-start' }}>Architecture</span>
              <h2 style={{ fontFamily: "var(--heading)", fontSize: "32px", fontWeight: 800, color: "var(--text-main)", letterSpacing: "-0.5px" }}>
                Built to Scale
              </h2>
            </div>
            <p style={{ color: "var(--text-muted)", fontSize: "15px", lineHeight: 1.6 }}>
              Each layer does one job, so search stays fast and bookings stay correct when demand spikes.
            </p>

            <div className="showcase-item">
              <span className="showcase-num">01</span>
              <div className="showcase-details">
                <h4>Tatkal Simulation</h4>
                <p>Seat inventory lives in shared memory with a write-ahead log, so rush-hour bookings stay fast and consistent.</p>
              </div>
            </div>

            <div className="showcase-item">
              <span className="showcase-num">02</span>
              <div className="showcase-details">
                <h4>Vacancy Matrix</h4>
                <p>Coach-wise vacancy charts for any train and date.</p>
              </div>
            </div>

            <div className="showcase-item">
              <span className="showcase-num">03</span>
              <div className="showcase-details">
                <h4>Delay Rebooking</h4>
                <p>When a train runs late, Railyn finds another train with free seats and offers a one-tap swap.</p>
              </div>
            </div>
          </motion.div>

          <motion.div 
            initial={{ x: 30, opacity: 0 }}
            whileInView={{ x: 0, opacity: 1 }}
            viewport={{ once: true }}
            transition={{ type: "spring", stiffness: 80 }}
            className="showcase-visual"
          >
            {/* The real request path, as wired in backend/app.py. */}
            <div className="stack-diagram" aria-label="Railyn architecture">
              <div className="stack-node"><b>React · Vite</b><small>Web client</small></div>
              <span className="stack-arrow">HTTPS · Clerk JWT</span>
              <div className="stack-node stack-core"><b>FastAPI</b><small>Booking &amp; search API</small></div>
              <span className="stack-arrow">reads / writes</span>
              <div className="stack-row">
                <div className="stack-node"><b>Shared memory</b><small>Seat counts + WAL</small></div>
                <div className="stack-node"><b>Redis</b><small>Search cache</small></div>
                <div className="stack-node"><b>MongoDB</b><small>Trains &amp; bookings</small></div>
              </div>
              <div className="stack-node stack-mqtt"><b>Live alerts</b><small>Signed-in SSE stream back to the client</small></div>
            </div>
          </motion.div>
        </div>
      </section>

      {/* Stats Counter Strip */}
      <section className="about-section">
        <motion.div 
          initial={{ y: 30, opacity: 0 }}
          whileInView={{ y: 0, opacity: 1 }}
          viewport={{ once: true }}
          transition={{ type: "spring", stiffness: 60 }}
          className="stats-container"
        >
          <div className="stat-box">
            <div className="stat-val">5,200+</div>
            <div className="stat-lbl">Trains</div>
          </div>
          <div className="stat-box">
            <div className="stat-val">8,900+</div>
            <div className="stat-lbl">Stations</div>
          </div>
          <div className="stat-box">
            <div className="stat-val">417K</div>
            <div className="stat-lbl">Schedule stops</div>
          </div>
          <div className="stat-box">
            <div className="stat-val">5</div>
            <div className="stat-lbl">Travel classes</div>
          </div>
        </motion.div>
      </section>
    </div>
  );
};

export default About;
