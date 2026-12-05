import React, { useEffect, useState } from 'react';
import { useAuth } from '@clerk/clerk-react';
import { formatDate } from '../utils/dateUtils';

const API_URL = import.meta.env.VITE_API_URL;

interface PassengerInfo {
  name: string;
  age: number | string;
  coach?: string;
  seat?: string | number;
  status?: string;
}

interface TicketProps {
  pnr: string;
  trainName: string;
  trainNumber: string;
  departureTime: string;
  arrivalTime: string;
  fromStn: string;
  toStn: string;
  date: string;
  classType: string;
  passengers: PassengerInfo[];
  status: string;
  duration?: string;
}

const Ticket: React.FC<TicketProps> = ({
  pnr,
  trainName,
  trainNumber,
  departureTime,
  arrivalTime,
  fromStn,
  toStn,
  date,
  classType,
  passengers = [],
  status,
  duration
}) => {
  const [qrData, setQrData] = useState<string | null>(null);
  const primaryPax = passengers[0] || { name: 'N/A', age: 'N/A' };

  const { getToken } = useAuth();

  // Server builds + signs the QR from the stored booking; we only say which PNR.
  useEffect(() => {
    if (!pnr) return;
    getToken()
      .then(token => fetch(`${API_URL}/qr/${pnr}`, { headers: { Authorization: `Bearer ${token}` } }))
      .then(res => (res.ok ? res.json() : Promise.reject(res.status)))
      .then(data => setQrData(data.qr_data))
      .catch(() => setQrData(null));
  }, [pnr, getToken]);

  return (
    <div className="physical-ticket">
      <div className="ticket-header">
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start' }}>
          <div>
            <span className="label">Passenger</span>
            <h2 className="passenger-name">
              {primaryPax.name} 
              {passengers.length > 1 && <span style={{ fontSize: '14px', opacity: 0.6, fontWeight: 500 }}> + {passengers.length - 1} more</span>}
            </h2>
            <div className="ticket-train-info">
              <span className="ticket-train-name">{trainName || 'Unknown Train'}</span>
              <span className="ticket-train-number">
                <span className="label-tiny">Train No.</span> {trainNumber || '-----'}
              </span>
            </div>
          </div>
          <div className="status-badge" data-status={status === "CANCELLED_SWAPPED" ? "CANCELLED" : status} title={status === "CANCELLED_SWAPPED" ? "CANCELLED" : status} style={{ margin: 0, flexShrink: 0 }}>
            {status?.startsWith("CANCELLED") ? "CAN" : (status || 'PENDING')}
          </div>
        </div>
        
        <div className="tk-train" style={{ marginTop: 20 }}>
          <div><span className="tk-label">Journey</span><b>{date ? formatDate(date) : 'TBD'}</b></div>
          <div className="tk-right"><span className="tk-label">Class</span><b>{classType || '—'}</b></div>
        </div>

        <div className="tk-route">
          <div className="tk-stop"><b>{departureTime?.slice(0, 5) || '--:--'}</b><span>{fromStn || '---'}</span></div>
          <div className="tk-line">{duration && <span>{duration}</span>}</div>
          <div className="tk-stop tk-right"><b>{arrivalTime?.slice(0, 5) || '--:--'}</b><span>{toStn || '---'}</span></div>
        </div>
      </div>
 
      <div className="ticket-divider" />
 
      <div className="ticket-footer-details">
        <div className="tk-ref">
          <div>
            <span className="tk-label">PNR</span>
            <div className="tk-pnr">{pnr}</div>
            <span className="tk-label">{passengers.length} passenger{passengers.length === 1 ? '' : 's'}</span>
          </div>
          <div className="qr-panel">
            {qrData ? (
              <img src={qrData} alt={`QR Code for PNR ${pnr}`} className="qr-img" />
            ) : (
              <div className="qr-loading"><div className="qr-shimmer"></div></div>
            )}
            <div className="qr-label">Scan to Verify</div>
          </div>
        </div>

        <ul className="tk-pax">
          {passengers.map((p, idx) => (
            <li key={idx} className={p.status === 'CAN' ? 'can' : undefined}>
              <span className="tk-pax-name">
                {p.name}{p.age ? <small> {p.age}</small> : null}
                {p.status === 'CAN' && <em>CAN</em>}
              </span>
              <b>{p.coach}-{p.seat}</b>
            </li>
          ))}
        </ul>
      </div>
    </div>
  );
};

export default Ticket;
