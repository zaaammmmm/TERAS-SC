import { useState } from 'react';
import { NavLink, useNavigate } from 'react-router-dom';
import {
  ArrowLeft, CalendarClock, ChartNoAxesCombined, DoorOpen, History,
  LayoutDashboard, LogOut, ShieldCheck, X,
} from 'lucide-react';
import { MYSUKA_PORTAL_DASHBOARD_URL } from '../../config/api.js';
import { useAuth } from '../../contexts/AuthContext.jsx';

const SidebarAdmin = ({ isOpen, onClose }) => {
  const navigate = useNavigate();
  const { authSource, logout } = useAuth();
  const [logoutMessage, setLogoutMessage] = useState('');

  const handleLogout = async (event) => {
    event.preventDefault();
    await logout();
    setLogoutMessage('Anda telah keluar dari akun.');
    window.setTimeout(() => {
      onClose?.();
      navigate('/', { replace: true });
    }, 500);
  };

  const links = [
    { to: '/admin/dashboard', label: 'Ringkasan', icon: LayoutDashboard, end: true },
    { to: '/admin/rooms', label: 'Manajemen ruangan', icon: DoorOpen },
    { to: '/admin/bookings', label: 'Kelola peminjaman', icon: CalendarClock },
    { to: '/admin/riwayat', label: 'Riwayat reservasi', icon: History },
  ];

  return (
    <>
      {isOpen && <button type="button" className="admin-sidebar-overlay" onClick={onClose} aria-label="Tutup navigasi" />}
      <aside className={`admin-sidebar ${isOpen ? 'is-open' : ''}`}>
        <div className="admin-sidebar-brand">
          <span className="admin-sidebar-brand-mark"><ShieldCheck size={19} /></span>
          <div><strong>TERAS SC</strong><span>ADMIN WORKSPACE</span></div>
          <button type="button" className="admin-sidebar-close" onClick={onClose} aria-label="Tutup menu"><X size={19} /></button>
        </div>

        <div className="admin-sidebar-section-label">WORKSPACE</div>
        <nav className="admin-sidebar-nav">
          {links.map(({ to, label, icon: Icon, end }) => (
            <NavLink key={to} to={to} end={end} onClick={onClose} className={({ isActive }) => `admin-sidebar-link ${isActive ? 'active' : ''}`}>
              <Icon size={18} strokeWidth={1.8} /><span>{label}</span>
              {to === '/admin/bookings' && <i className="admin-sidebar-link-indicator" />}
            </NavLink>
          ))}
        </nav>

        <div className="admin-sidebar-spacer" />
        <div className="admin-sidebar-help">
          <div className="admin-sidebar-help-icon"><ChartNoAxesCombined size={17} /></div>
          <strong>Kelola ruang lebih baik</strong>
          <p>Pantau permintaan dan penggunaan ruang Student Center.</p>
        </div>
        {authSource === 'mysuka' ? (
          <a href={MYSUKA_PORTAL_DASHBOARD_URL} className="admin-sidebar-logout no-underline" onClick={onClose}>
            <ArrowLeft size={17} /> Kembali ke My-SUKA
          </a>
        ) : (
          <button type="button" className="admin-sidebar-logout" onClick={handleLogout}>
            <LogOut size={17} /> Keluar dari akun
          </button>
        )}
        {logoutMessage && <div className="admin-logout-toast">{logoutMessage}</div>}
      </aside>
    </>
  );
};

export default SidebarAdmin;
