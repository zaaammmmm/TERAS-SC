import { useEffect, useRef, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { API_BASE_URL, MYSUKA_PORTAL_DASHBOARD_URL } from '../../config/api.js';
import { useAuth } from '../../contexts/AuthContext.jsx';

const SsoCallback = () => {
  const [searchParams] = useSearchParams();
  const navigate = useNavigate();
  const { login } = useAuth();
  const started = useRef(false);
  const [message, setMessage] = useState('Memverifikasi sesi My-SUKA...');

  useEffect(() => {
    if (started.current) return;
    started.current = true;

    const code = searchParams.get('code');
    const state = searchParams.get('state');
    // Remove authorization code and state from visible URL/history immediately.
    window.history.replaceState({}, document.title, window.location.pathname);

    if (!code || !state) {
      setMessage('Parameter SSO tidak lengkap. Silakan masuk melalui My-SUKA.');
      return;
    }

    const completeCallback = async () => {
      try {
        const response = await fetch(`${API_BASE_URL}/auth/sso/callback`, {
          method: 'POST',
          credentials: 'include',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ code, state }),
        });
        const data = await response.json().catch(() => ({}));
        if (!response.ok) {
          throw new Error(data.message || 'Autentikasi SSO gagal.');
        }
        if (!data._id || !data.role || data.authSource !== 'mysuka') {
          throw new Error('Respons autentikasi SSO tidak lengkap.');
        }
        login(data);
        navigate('/dashboard', { replace: true });
      } catch (error) {
        setMessage(error.message || 'Tidak dapat menghubungi server TERAS-SC.');
      }
    };

    completeCallback();
  }, [login, navigate, searchParams]);

  return (
    <main className="min-h-screen flex items-center justify-center bg-[#F8FAFC] px-4">
      <section className="w-full max-w-md rounded-2xl bg-white p-8 text-center shadow-xl border border-gray-200">
        <h1 className="text-2xl font-bold text-[#155E38]">TERAS SC</h1>
        <p className="mt-3 text-sm text-gray-600" role="status">{message}</p>
        {message !== 'Memverifikasi sesi My-SUKA...' && (
          <a
            href={MYSUKA_PORTAL_DASHBOARD_URL}
            className="mt-5 inline-flex rounded-lg bg-[#155E38] px-4 py-2 text-sm font-semibold text-white no-underline hover:bg-[#0F4A2C]"
          >
            Kembali ke My-SUKA
          </a>
        )}
      </section>
    </main>
  );
};

export default SsoCallback;
