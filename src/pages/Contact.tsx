import { useEffect, useState } from 'react';
import { Sun, Moon, MessageSquare, Phone, Mail, Clock } from 'lucide-react';
import { useTheme } from '../lib/theme';
import { api } from '../lib/api';
import SiteFooter from '../components/SiteFooter';

export default function Contact() {
  const { theme, toggleTheme } = useTheme();
  const isLight = theme === 'light';

  const [profile, setProfile] = useState({
    name: 'Pawan Kumar',
    email: 'lpawankumar015221684@gmail.com',
    mobile: '6398743132',
  });

  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [phone, setPhone] = useState('');
  const [subject, setSubject] = useState('Plan Activation / Payment Inquiry');
  const [message, setMessage] = useState('');
  const [sent, setSent] = useState(false);
  const [scrolled, setScrolled] = useState(false);

  useEffect(() => {
    const onScroll = () => setScrolled(window.scrollY > 12);
    onScroll();
    window.addEventListener('scroll', onScroll, { passive: true });
    return () => window.removeEventListener('scroll', onScroll);
  }, []);

  useEffect(() => {
    const items = Array.from(document.querySelectorAll<HTMLElement>('.stagger-item'));
    if (!items.length) return;
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches || typeof IntersectionObserver === 'undefined') {
      items.forEach((el) => el.classList.add('is-visible'));
      return;
    }
    const obs = new IntersectionObserver(
      (entries) => {
        entries.forEach((entry) => {
          if (entry.isIntersecting) {
            entry.target.classList.add('is-visible');
            obs.unobserve(entry.target);
          }
        });
      },
      { threshold: 0.08 }
    );
    items.forEach((el, idx) => {
      el.style.transitionDelay = `${idx * 45}ms`;
      obs.observe(el);
    });
    return () => obs.disconnect();
  }, []);

  useEffect(() => {
    (async () => {
      try {
        const res = await api.developerProfile();
        if (res.name) {
          setProfile({
            name: res.name || 'Pawan Kumar',
            email: res.email || 'lpawankumar015221684@gmail.com',
            mobile: res.mobile || '6398743132',
          });
        }
      } catch {
        /* fallback to defaults */
      }
    })();
  }, []);

  const waText = `Hello PixelJadu Support,

Name: ${name || 'Customer'}
Email: ${email || 'Not specified'}
Phone: ${phone || 'Not specified'}
Subject: ${subject}
Message: ${message}`;

  const waUrl = `https://api.whatsapp.com/send/?phone=91${profile.mobile}&text=${encodeURIComponent(waText)}`;

  function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setSent(true);
    const win = window.open(waUrl, '_blank', 'noopener,noreferrer');
    if (!win) {
      window.location.href = waUrl;
    }
  }

  return (
    <div className={`min-h-screen overflow-x-clip ${isLight ? 'bg-[#756357] text-[#F5F0E7]' : 'bg-[var(--ink-0,#0C0C0E)] text-[var(--text-hi,#F5F2EC)]'}`}>
      {/* Header */}
      <header className={`sticky top-0 z-50 border-b transition-all duration-200 ${
        isLight
          ? scrolled
            ? 'border-[#C9A468]/35 bg-[#756357]/95 backdrop-blur-xl shadow-sm'
            : 'border-[#C9A468]/25 bg-[#756357]/85 backdrop-blur-md'
          : scrolled
          ? 'edge-light border-white/20 bg-[var(--ink-0,#0C0C0E)]/95 backdrop-blur-xl shadow-lg'
          : 'edge-light border-white/10 bg-[var(--ink-0,#0C0C0E)]/80 backdrop-blur-md'
      }`}>
        <div className="mx-auto flex max-w-7xl items-center justify-between gap-2 px-4 sm:px-6 py-4">
          <a href="/"data-cursor="OPEN"className="flex items-center gap-2.5 sm:gap-3 min-w-0 rounded-lg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent,#C9A468)]">
            <img
              src="/pixeljadu-logo.png"
              alt="PixelJadu"
              className="h-8 w-8 shrink-0 rounded-lg bg-white p-0.5 object-contain shadow-sm"
            />
            <span className={`truncate text-sm font-semibold tracking-wider ${isLight ? 'text-[#F5F0E7]' : 'text-[var(--text-hi,#F5F2EC)]'}`}>
              PixelJadu
            </span>
            <span className={`shrink-0 rounded px-2 py-0.5 text-[10px] font-medium border ${
              isLight ? 'text-[#E7CFA4] bg-[#263B32] border-[#C9A468]/30' : 'text-[var(--accent,#C9A468)] bg-[var(--accent,#C9A468)]/10 border-[var(--accent,#C9A468)]/25'
            }`}>
              Contact
            </span>
          </a>

          <div className="flex items-center gap-2.5 sm:gap-3 shrink-0">
            <button
              type="button"
              onClick={toggleTheme}
              className={`key-press rounded-lg border p-2 text-xs transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent,#C9A468)] ${isLight ? 'border-[#C9A468]/30 bg-[#5E4F45] text-[#F5F0E7] hover:bg-[#4A3E36]' : 'border-white/10 bg-white/5 text-white/70 hover:text-white'}`}
              title="Toggle theme"
            >
              {isLight ? <Moon size={15} /> : <Sun size={15} />}
            </button>
            <a
              href="/pricing"
              data-cursor="OPEN"
              className="btn-fill-swipe key-press rounded-lg bg-[#e5373f] px-3.5 sm:px-4 py-2 text-xs font-semibold text-white transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent,#C9A468)]"
            >
              View plans
            </a>
          </div>
        </div>
      </header>

      {/* Main Container */}
      <main className="mx-auto max-w-5xl px-4 sm:px-6 py-12 sm:py-16">
        <div className="stagger-item text-center space-y-3">
          <p className={`text-xs font-semibold ${isLight ? 'text-[#E7CFA4]' : 'text-[var(--accent,#C9A468)]'}`}>
            Support & direct inquiries
          </p>
          <h1 className="text-3xl font-medium tracking-tight sm:text-4xl">
            Get in Touch With Our Studio
          </h1>
          <p className={`mx-auto max-w-2xl text-xs sm:text-sm leading-relaxed ${isLight ? 'text-[#F5F0E7]/75' : 'opacity-75'}`}>
            Questions regarding squad kit orders, multi-angle sequences, UPI payment, or manual account activation.
          </p>
        </div>

        <div className="mt-12 grid gap-8 md:grid-cols-5">
          {/* Left: Contact Info Cards */}
          <div className="md:col-span-2 space-y-4 min-w-0">
            {/* WhatsApp Direct Card */}
            <div className={`stagger-item rounded-2xl border p-5 space-y-3 ${isLight ? 'bg-[#5E4F45] border-[#C9A468]/30 text-[#F5F0E7]' : 'edge-light bg-[var(--ink-1,#141418)] border-white/10'}`}>
              <div className="flex items-center gap-3">
                <div className="flex h-9 w-9 items-center justify-center rounded-xl bg-emerald-500/15 text-emerald-400">
                  <MessageSquare size={18} />
                </div>
                <div>
                  <h3 className="text-sm font-semibold">WhatsApp support</h3>
                  <p className={`text-[11px] ${isLight ? 'text-[#F5F0E7]/75' : 'opacity-60'}`}>Replies usually within minutes</p>
                </div>
              </div>
              <p className={`text-xs ${isLight ? 'text-[#F5F0E7]/75' : 'opacity-75'}`}>
                Send your payment confirmation or 12-digit transaction ID directly to our desk for immediate verification.
              </p>
              <a
                href={`https://api.whatsapp.com/send/?phone=91${profile.mobile}&text=${encodeURIComponent('Hello PixelJadu Admin, I need support with AI Studio.')}`}
                target="_blank"
                rel="noreferrer"
                data-cursor="OPEN"
                className="key-press inline-flex w-full items-center justify-center gap-2 rounded-xl bg-emerald-600 py-2.5 text-xs font-semibold text-white hover:bg-emerald-500 transition-colors"
              >
                <MessageSquare size={14} /> Open WhatsApp chat
              </a>
            </div>

            {/* Official Mobile */}
            <div className={`stagger-item rounded-2xl border p-5 space-y-1.5 ${isLight ? 'bg-[#5E4F45] border-[#C9A468]/30 text-[#F5F0E7]' : 'edge-light bg-[var(--ink-1,#141418)] border-white/10'}`}>
              <div className={`flex items-center gap-2 text-xs ${isLight ? 'text-[#F5F0E7]/75' : 'opacity-60'}`}>
                <Phone size={13} />
                <span className="font-medium">Direct phone</span>
              </div>
              <a href={`tel:+91${profile.mobile}`} data-cursor="OPEN"className={`link-border-draw text-lg font-mono font-semibold block ${isLight ? 'text-[#E7CFA4]' : 'text-[var(--accent,#C9A468)]'}`}>
                +91 {profile.mobile}
              </a>
              <p className={`text-[11px] ${isLight ? 'text-[#F5F0E7]/75' : 'opacity-60'}`}>Available 9:00 AM &ndash; 11:00 PM IST</p>
            </div>

            {/* Official Email */}
            <div className={`stagger-item rounded-2xl border p-5 space-y-1.5 min-w-0 ${isLight ? 'bg-[#5E4F45] border-[#C9A468]/30 text-[#F5F0E7]' : 'edge-light bg-[var(--ink-1,#141418)] border-white/10'}`}>
              <div className={`flex items-center gap-2 text-xs ${isLight ? 'text-[#F5F0E7]/75' : 'opacity-60'}`}>
                <Mail size={13} />
                <span className="font-medium">Inquiries & billing</span>
              </div>
              <a href={`mailto:${profile.email}`} data-cursor="OPEN"className={`link-border-draw text-xs font-medium block truncate ${isLight ? 'text-[#E7CFA4]' : 'text-[var(--accent,#C9A468)]'}`}>
                {profile.email}
              </a>
              <p className={`text-[11px] ${isLight ? 'text-[#F5F0E7]/75' : 'opacity-60'}`}>General inquiries and partnerships</p>
            </div>

            {/* Turnaround Guarantee */}
            <div className={`stagger-item rounded-2xl border p-4 text-xs space-y-1 ${
              isLight ? 'border-[#C9A468]/30 bg-[#263B32] text-[#F5F0E7] font-medium' : 'edge-light border-[var(--accent,#C9A468)]/30 bg-[var(--accent,#C9A468)]/10 text-[var(--accent,#C9A468)]'
            }`}>
              <div className={`flex items-center gap-1.5 font-semibold ${isLight ? 'text-[#E7CFA4]' : ''}`}>
                <Clock size={14} />
                <span>30-minute activation</span>
              </div>
              <p className={`text-[11px] leading-relaxed ${isLight ? 'text-[#F5F0E7]/85' : 'opacity-90'}`}>
                After transferring via UPI, submit your 12-digit transaction ID on the checkout page or send it on WhatsApp. Account credits are activated promptly upon receipt.
              </p>
            </div>
          </div>

          {/* Right: Interactive Contact Form */}
          <div className={`stagger-item md:col-span-3 rounded-2xl border p-6 sm:p-8 transition-colors shadow-sm min-w-0 ${isLight ? 'bg-[#5E4F45] border-[#C9A468]/30 text-[#F5F0E7]' : 'edge-light bg-[var(--ink-1,#141418)] border-white/10'}`}>
            <h2 className="text-lg font-semibold tracking-tight">Send a message</h2>
            <p className={`text-xs mt-0.5 ${isLight ? 'text-[#F5F0E7]/75' : 'opacity-60'}`}>
              Fill in your details below to dispatch your message to our desk.
            </p>

            {sent && (
              <div className={`mt-4 rounded-xl border p-3.5 text-xs space-y-1.5 ${isLight ? 'border-emerald-500/30 bg-[#263B32] text-emerald-300' : 'border-emerald-500/30 bg-emerald-500/10 text-emerald-400'}`}>
                <p className="font-semibold">Message prepared. WhatsApp chat is ready.</p>
                <p className="text-[11px] opacity-80">If WhatsApp did not open automatically, click below:</p>
                <a
                  href={waUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-600 px-3.5 py-1.5 text-xs font-semibold text-white hover:bg-emerald-500 transition-colors"
                >
                  <MessageSquare size={13} /> Open WhatsApp chat
                </a>
              </div>
            )}

            <form onSubmit={handleSubmit} className="mt-5 space-y-3.5">
              <div>
                <label className={`text-xs font-medium ${isLight ? 'text-[#F5F0E7]/75' : 'opacity-70'}`}>Full name</label>
                <input
                  type="text"
                  required
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  placeholder="Rahul Sharma"
                  className={`mt-1 w-full rounded-xl border px-3.5 py-2 text-xs focus:outline-none transition-colors ${
                    isLight ? 'border-[#C9A468]/30 bg-[#263B32] text-[#F5F0E7] placeholder:text-[#F5F0E7]/50 focus:border-[#C9A468]' : 'border-white/10 bg-black/50 text-white focus:border-white/30'
                  }`}
                />
              </div>

              <div className="grid sm:grid-cols-2 gap-3">
                <div>
                  <label className={`text-xs font-medium ${isLight ? 'text-[#F5F0E7]/75' : 'opacity-70'}`}>Email address</label>
                  <input
                    type="email"
                    required
                    value={email}
                    onChange={(e) => setEmail(e.target.value)}
                    placeholder="name@company.com"
                    className={`mt-1 w-full rounded-xl border px-3.5 py-2 text-xs focus:outline-none transition-colors ${
                      isLight ? 'border-[#C9A468]/30 bg-[#263B32] text-[#F5F0E7] placeholder:text-[#F5F0E7]/50 focus:border-[#C9A468]' : 'border-white/10 bg-black/50 text-white focus:border-white/30'
                    }`}
                  />
                </div>

                <div>
                  <label className={`text-xs font-medium ${isLight ? 'text-[#F5F0E7]/75' : 'opacity-70'}`}>Mobile number</label>
                  <input
                    type="tel"
                    required
                    value={phone}
                    onChange={(e) => setPhone(e.target.value)}
                    placeholder="10-digit mobile number"
                    className={`mt-1 w-full rounded-xl border px-3.5 py-2 text-xs focus:outline-none transition-colors ${
                      isLight ? 'border-[#C9A468]/30 bg-[#263B32] text-[#F5F0E7] placeholder:text-[#F5F0E7]/50 focus:border-[#C9A468]' : 'border-white/10 bg-black/50 text-white focus:border-white/30'
                    }`}
                  />
                </div>
              </div>

              <div>
                <label className={`text-xs font-medium ${isLight ? 'text-[#F5F0E7]/75' : 'opacity-70'}`}>Topic</label>
                <select
                  value={subject}
                  onChange={(e) => setSubject(e.target.value)}
                  className={`mt-1 w-full rounded-xl border px-3.5 py-2 text-xs focus:outline-none transition-colors ${
                    isLight ? 'border-[#C9A468]/30 bg-[#263B32] text-[#F5F0E7] focus:border-[#C9A468]' : 'border-white/10 bg-black/50 text-white focus:border-white/30'
                  }`}
                >
                  <option value="Plan Activation / Payment Inquiry">Plan activation and payment confirmation</option>
                  <option value="Bespoke Athletic Custom Request">Custom athletic kit request</option>
                  <option value="Credit Limit Increase">Credit limit increase or upgrade</option>
                  <option value="Enterprise Sportswear Partnership">Sportswear club partnership</option>
                  <option value="Technical Support">Technical support</option>
                </select>
              </div>

              <div>
                <label className={`text-xs font-medium ${isLight ? 'text-[#F5F0E7]/75' : 'opacity-70'}`}>Message</label>
                <textarea
                  required
                  rows={4}
                  value={message}
                  onChange={(e) => setMessage(e.target.value)}
                  placeholder="Details, transaction ID, or design specifications"
                  className={`mt-1 w-full rounded-xl border p-3.5 text-xs focus:outline-none transition-colors ${
                    isLight ? 'border-[#C9A468]/30 bg-[#263B32] text-[#F5F0E7] placeholder:text-[#F5F0E7]/50 focus:border-[#C9A468]' : 'border-white/10 bg-black/50 text-white focus:border-white/30'
                  }`}
                />
              </div>

              <button
                type="submit"
                data-cursor="OPEN"
                className="btn-fill-swipe key-press w-full rounded-xl bg-[#e5373f] py-2.5 text-xs font-semibold text-white transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent,#C9A468)]"
              >
                Send message via WhatsApp
              </button>
            </form>
          </div>
        </div>
      </main>

      <SiteFooter />
    </div>
  );
}
