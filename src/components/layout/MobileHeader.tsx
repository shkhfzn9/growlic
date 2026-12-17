'use client';

import React, { useEffect, useState } from 'react';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { useSelector } from 'react-redux';
import { RootState } from '@/redux/store';
import { getRestaurantDetails } from '@/actions/auth';
import { getVocabulary } from '@/config/businessVocabulary';
import {
  LayoutDashboard,
  ShoppingCart,
  UtensilsCrossed,
  Users,
  Settings,
  TrendingUp,
  LogOut,
  Menu,
  X,
  Megaphone,
  Code2,
  Wallet,
  Percent,
  ClipboardList,
  Calendar,
  Boxes,
  BarChart3,
  FileSpreadsheet,
} from 'lucide-react';

interface MobileHeaderProps {
  restaurantName?: string;
  email?: string;
  onLogout: () => void;
}

const navLinks = [
  { href: '/admin/appointments', label: 'Bookings & Schedule', icon: Calendar },
  { href: '/admin/orders', label: 'Orders', icon: ShoppingCart },
  { href: '/admin/dashboard', label: 'Dashboard', icon: LayoutDashboard },
  { href: '/admin/pnl', label: 'Profit & Loss', icon: BarChart3 },
  { href: '/admin/inventory', label: 'Inventory & Analytics', icon: Boxes },
  { href: '/admin/stock-sheet', label: 'Stock Sheet', icon: FileSpreadsheet },
  { href: '/admin/expense', label: 'Expense Tracker', icon: Wallet },
  { href: '/admin/discounts', label: 'Discounts & Offers', icon: Percent },
  { href: '/admin/menu', label: 'Menu', icon: UtensilsCrossed },
  { href: '/admin/customers', label: 'Customers', icon: Users },
  { href: '/admin/sop-tracker', label: 'SOP & Staff', icon: ClipboardList },
  { href: '/admin/settings', label: 'Settings & QR', icon: Settings },
  { href: '/admin/upsell', label: 'Upsell & Rules', icon: TrendingUp },
  { href: '/admin/promos', label: 'Promos & Ads', icon: Megaphone },
  { href: '/admin/developer-promo', label: 'Developer Promo', icon: Code2 },
];

export default function MobileHeader({ restaurantName, email, onLogout }: MobileHeaderProps) {
  const pathname = usePathname();
  const auth = useSelector((state: RootState) => state.auth);
  const [mounted, setMounted] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);
  const [businessCategory, setBusinessCategory] = useState<string>(() => {
    return auth.businessCategory || 'restaurant';
  });

  useEffect(() => {
    setMounted(true);
  }, []);

  useEffect(() => {
    const fetchBusinessInfo = async () => {
      try {
        const details = await getRestaurantDetails();
        if (details?.businessCategory) {
          setBusinessCategory(details.businessCategory);
        } else if (details?.themePreset === 'rose_quartz' || details?.themePreset === 'velvet_noir') {
          setBusinessCategory('salon');
        } else if (details?.themePreset === 'carbon_crimson' || details?.themePreset === 'cyber_cyan') {
          setBusinessCategory('detailing');
        }
      } catch (err) {
        // Quiet fallback
      }
    };

    fetchBusinessInfo();
  }, []);

  const vocab = getVocabulary(businessCategory);

  const filteredNavLinks = navLinks.filter((link) => {
    if (link.href === '/admin/appointments' && businessCategory === 'restaurant') {
      return false;
    }
    return true;
  });

  const getLinkLabel = (link: { href: string; label: string }) => {
    if (link.href === '/admin/appointments') return businessCategory === 'salon' ? 'Bookings & Schedule' : 'Appointments & Schedule';
    if (link.href === '/admin/menu') return vocab.itemsNoun;
    if (link.href === '/admin/orders') return vocab.ordersNoun;
    if (link.href === '/admin/settings') return `Settings & ${vocab.tableNoun.split(' ')[0] || 'QR'}`;
    return link.label;
  };

  return (
    <>
      <header className="md:hidden flex justify-between items-center px-4 py-3 bg-[#1C2333] border-b border-white/10 sticky top-0 z-30">
        <div>
          <div className="flex items-center gap-1.5">
            <h2 className="text-sm font-bold text-white">Growlic</h2>
            <span className="bg-yellow-500/20 text-yellow-500 border border-yellow-500/30 text-[8px] font-extrabold uppercase px-1.5 py-0.5 rounded leading-none">Beta</span>
          </div>
          {mounted && restaurantName && (
            <span className="text-[10px] text-white/50 font-medium block">{restaurantName}</span>
          )}
        </div>
        <button
          onClick={() => setMenuOpen(!menuOpen)}
          className="p-2 rounded-lg text-white/70 hover:text-white hover:bg-[#2A3347] transition-colors"
        >
          {menuOpen ? <X className="w-5 h-5" /> : <Menu className="w-5 h-5" />}
        </button>
      </header>

      {menuOpen && (
        <div className="md:hidden fixed top-[53px] inset-x-0 bottom-0 bg-[#1C2333] z-20 p-4 flex flex-col justify-between overflow-y-auto">
          <nav className="flex flex-col gap-1">
            {filteredNavLinks.map((link) => {
              const isActive = pathname === link.href || pathname.startsWith(`${link.href}/`);
              const Icon = link.icon;
              const label = getLinkLabel(link);
              return (
                <Link
                  key={link.href}
                  href={link.href}
                  onClick={() => setMenuOpen(false)}
                  className={`flex items-center gap-3 px-4 py-3 rounded-lg text-sm font-medium transition-colors ${
                    isActive
                      ? 'bg-[#C0181A] text-white'
                      : 'text-white/70 hover:bg-[#2A3347] hover:text-white'
                  }`}
                >
                  <Icon className="w-[18px] h-[18px]" />
                  {label}
                </Link>
              );
            })}
          </nav>

          <div className="mt-6 pt-4 border-t border-white/10">
            {email && (
              <div className="text-xs text-white/40 mb-3 px-1">{email}</div>
            )}
            <button
              onClick={onLogout}
              className="w-full flex items-center justify-center gap-2 bg-[#C0181A]/10 text-[#C0181A] font-medium text-sm py-3 rounded-lg hover:bg-[#C0181A]/20 transition-colors"
            >
              <LogOut className="w-4 h-4" />
              Logout
            </button>
          </div>
        </div>
      )}
    </>
  );
}
