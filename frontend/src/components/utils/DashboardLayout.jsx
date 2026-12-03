// file: src/components/DashboardLayout.jsx

import { useState } from 'react';
import { Navigate } from 'react-router-dom';
import { MYSUKA_PORTAL_DASHBOARD_URL } from '../../config/api.js';
import { useAuth } from '../../contexts/AuthContext.jsx';
import HeaderAdmin from './HeaderAdmin';
import HeaderMain from './HeaderMain';
import Sidebar from './Sidebar'; // Sidebar User
import SidebarAdmin from './SidebarAdmin'; // Sidebar Admin

const DashboardLayout = ({ children }) => {
    const [sidebarOpen, setSidebarOpen] = useState(false);
    const {
      user,
      authSource,
      loading,
      idleWarningRemainingMs,
      reportActivity,
    } = useAuth();

    if (loading) {
        return (
            <div className="min-h-screen flex items-center justify-center bg-[#F8FAFC] text-sm text-gray-600">
                Memuat sesi...
            </div>
        );
    }

    // Jika belum login, redirect ke halaman login
    if (!user) {
        return <Navigate to="/login" replace />;
    }

    const userRole = user.role;
    const ActiveSidebar = userRole === 'admin' ? SidebarAdmin : Sidebar;
    const ActiveHeader = userRole === 'admin' ? HeaderAdmin : HeaderMain;
    const warningSeconds = idleWarningRemainingMs !== null
      ? Math.max(0, Math.ceil(idleWarningRemainingMs / 1000))
      : null;

    return (
    <div className="app-shell flex flex-col min-h-screen bg-[#F8FAFC]">

        <ActiveHeader sidebarOpen={sidebarOpen} onToggleSidebar={() => setSidebarOpen(!sidebarOpen)} />

        {authSource === 'mysuka' && warningSeconds !== null && warningSeconds > 0 && (
          <div
            role="alert"
            className="fixed bottom-4 right-4 z-50 max-w-sm rounded-xl border border-amber-300 bg-amber-50 p-4 text-xs text-amber-900 shadow-lg"
          >
            <p className="font-bold">Sesi My-SUKA akan segera berakhir</p>
            <p className="mt-1">
              Tidak ada aktivitas terdeteksi. Sesi berakhir dalam {Math.floor(warningSeconds / 60)}m {warningSeconds % 60}d.
            </p>
            <div className="mt-3 flex gap-2">
              <button
                type="button"
                onClick={() => reportActivity(true)}
                className="rounded-lg bg-[#155E38] px-3 py-1.5 font-semibold text-white hover:bg-[#0F4A2C]"
              >
                Tetap Masuk
              </button>
              <a
                href={MYSUKA_PORTAL_DASHBOARD_URL}
                className="rounded-lg border border-amber-400 px-3 py-1.5 font-semibold text-amber-900 no-underline hover:bg-amber-100"
              >
                Kembali ke My-SUKA
              </a>
            </div>
          </div>
        )}

        <div className="flex flex-grow pt-[76px] min-h-[calc(100vh-76px)]">

            {/* KONDISIONAL SIDEBAR */}
            <ActiveSidebar isOpen={sidebarOpen} onClose={() => setSidebarOpen(false)} />

            <main className={`flex-grow min-w-0 p-4 sm:p-7 lg:p-8 overflow-y-auto overflow-x-hidden h-full transition-all duration-300 ${sidebarOpen ? 'blur-sm pointer-events-none md:pointer-events-auto md:blur-none' : ''} md:ml-0`}>
                {children}
            </main>
        </div>
    </div>
    );
};

export default DashboardLayout;
