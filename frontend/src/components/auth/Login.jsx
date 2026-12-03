import { useState } from "react";
import { FaEye, FaEyeSlash } from "react-icons/fa";
import { useNavigate } from "react-router-dom";
import { API_BASE_URL } from "../../config/api.js";
import { useAuth } from "../../contexts/AuthContext.jsx";

const Login = () => {
  const navigate = useNavigate();
  const { login } = useAuth();
  const [identifier, setIdentifier] = useState("");
  const [password, setPassword] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");

  const ssoLoginHref = `${API_BASE_URL}/auth/sso/login`;

  const handleSubmit = async (e) => {
    e.preventDefault();
    setLoading(true);
    setError("");

    try {
      const response = await fetch(`${API_BASE_URL}/auth/login`, {
        method: "POST",
        credentials: "include",
        headers: {
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ identifier, password }),
      });

      const data = await response.json().catch(() => ({}));
      if (!response.ok) {
        throw new Error(data.message || "Login failed");
      }

      login(data);
      const redirectPath = data.role === "admin" ? "/admin/dashboard" : "/dashboard";
      navigate(redirectPath, { replace: true });
    } catch (err) {
      setError(err.message || "Network error. Please try again.");
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="flex justify-center items-center w-full min-h-screen bg-[#F8FAFC] px-4 sm:px-6">
      <div className="bg-white p-6 sm:p-8 rounded-2xl shadow-2xl shadow-black/10 w-full max-w-[360px] sm:max-w-md text-center border border-gray-200">
        <h1 className="text-[#155E38] text-2xl sm:text-3xl font-bold mb-1">TERAS SC</h1>
        <p className="text-gray-600 text-xs sm:text-sm mb-6">Student Center Reservation System</p>

        {/* SSO My-SUKA untuk mahasiswa, dosen, dan staf */}
        <a
          href={ssoLoginHref}
          className="flex items-center justify-center w-full bg-[#155E38] text-white p-2.5 sm:p-3 rounded-lg text-sm font-semibold hover:bg-[#0F4A2C] transition-colors duration-300 no-underline mb-3"
        >
          Masuk dengan My-SUKA
        </a>
        <p className="text-gray-600 text-xs mb-5">
          Mahasiswa, dosen, dan staf wajib masuk menggunakan akun My-SUKA.
        </p>

        <div className="relative flex items-center my-5">
          <div className="flex-grow border-t border-gray-200" />
          <span className="mx-3 text-xs font-semibold text-gray-500 uppercase tracking-wider">
            Admin / Petugas Lokal
          </span>
          <div className="flex-grow border-t border-gray-200" />
        </div>

        {/* Form Login Lokal (Khusus admin/petugas operasional) */}
        <form className="flex flex-col" onSubmit={handleSubmit}>
          {error && <p className="text-red-600 mb-3 text-xs sm:text-sm">{error}</p>}

          <input
            type="text"
            placeholder="Email Admin / Petugas"
            className="p-2 sm:p-3 mb-3 border border-gray-300 rounded-lg text-sm focus:border-[#155E38] focus:ring-1 focus:ring-[#155E38] focus:outline-none w-full"
            value={identifier}
            onChange={(e) => setIdentifier(e.target.value)}
            required
          />

          <div className="relative mb-4">
            <input
              type={showPassword ? "text" : "password"}
              placeholder="Password"
              className="p-2 sm:p-3 w-full border border-gray-300 rounded-lg text-sm focus:border-[#155E38] focus:ring-1 focus:ring-[#155E38] focus:outline-none pr-10"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              required
            />
            <span
              onClick={() => setShowPassword(!showPassword)}
              className="absolute right-3 top-1/2 transform -translate-y-1/2 text-gray-500 hover:text-[#155E38] cursor-pointer transition-colors"
            >
              {showPassword ? <FaEyeSlash /> : <FaEye />}
            </span>
          </div>

          <button
            type="submit"
            disabled={loading}
            className="bg-white border border-[#155E38] text-[#155E38] p-2 sm:p-3 rounded-lg text-sm font-semibold hover:bg-[#E4F1E8] transition-colors duration-300 disabled:opacity-50 w-full"
          >
            {loading ? "Loading..." : "Login Lokal"}
          </button>
        </form>
      </div>
    </div>
  );
};

export default Login;
