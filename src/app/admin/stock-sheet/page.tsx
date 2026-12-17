'use client';

import React from 'react';
import dynamic from 'next/dynamic';

const StockSheetPage = dynamic(
  () => import('@/features/stockSheet/components/StockSheetPage'),
  {
    ssr: false,
    loading: () => (
      <div className="flex flex-col gap-5 w-full animate-pulse">
        <div className="h-20 bg-white border border-[#E2E6EA] rounded-2xl" />
        <div className="h-96 bg-white border border-[#E2E6EA] rounded-xl" />
      </div>
    ),
  }
);

export default function AdminStockSheetPage() {
  return <StockSheetPage />;
}
