'use client';

import React, { useState, useEffect } from 'react';
import SalesNavigation from '@/app/components/sales/sales-navigation';
import SalesInvoice, { type SaleItem } from '@/app/components/sales/sales-invoice';
import { useAlert } from '@/app/components/ui/custom-alert';
import { apiGet, apiSend, errorMessage, isNetworkError } from '@/app/lib/api-client';
import { useLiveRefresh } from '@/app/lib/use-live-refresh';

interface StockItem {
  product_id: number;
  product_name: string;
  description: string;
  quantity: number;
  unit_price: number | null;
  is_active: boolean;
}

export default function SalesPage() {
  const [isPopupOpen, setIsPopupOpen] = useState(false);
  const [saleItems, setSaleItems] = useState<SaleItem[]>([]);
  const [quantityPerProduct, setQuantityPerProduct] = useState(0);
  const [sellingPricePerProduct, setSellingPricePerProduct] = useState(0);
  const [productName, setProductName] = useState("");
  const [loading, setLoading] = useState<boolean>(true);
  const [customerName, setCustomerName] = useState("");
  const [customerId, setCustomerId] = useState<number | null>(null);
  const [saleDate, setSaleDate] = useState("");
  const [stockItems, setStockItems] = useState<StockItem[]>([]);
  const [customerPrices, setCustomerPrices] = useState<Map<number, number>>(new Map());
  const [isSubmitting, setIsSubmitting] = useState(false);
  const { show: showAlert, alert } = useAlert();
  const showModal = showAlert;

  const fetchStock = async (): Promise<string | null> => {
    try {
      const data = await apiGet<StockItem[]>("/api/stock", { background: true });
      setStockItems(data.filter((item) => item.is_active !== false));
      return null;
    } catch (error) {
      return errorMessage(error);
    }
  };

  useEffect(() => {
    async function loadData() {
      const problem = await fetchStock();
      setLoading(false);
      if (problem) showAlert('error', 'Could Not Load Products', problem);
    }
    loadData();
  }, [showAlert]);

  useEffect(() => {
    async function loadCustomerPrices() {
      if (!customerId) {
        setCustomerPrices(new Map());
        return;
      }
      try {
        const res = await apiGet<{ product_id: number; selling_price: number }[]>(
          `/api/customers/${customerId}/prices`
        );
        const pricesMap = new Map<number, number>();
        res.forEach((p: { product_id: number; selling_price: number }) => {
          pricesMap.set(p.product_id, p.selling_price);
        });
        setCustomerPrices(pricesMap);
      } catch (error) {
        setCustomerPrices(new Map());
      }
    }
    loadCustomerPrices();
  }, [customerId]);

  useLiveRefresh(fetchStock, 10000, isPopupOpen && !loading);

  const stock = stockItems.find((item) => item.product_name === productName);
  const availableStock = stock?.quantity ?? 0;

  const handleClick = () => {
    setIsPopupOpen(true);
    fetchStock();
  };

  const handleClosePopup = () => {
    setIsPopupOpen(false);
    setProductName("");
    setQuantityPerProduct(0);
    setSellingPricePerProduct(0);
  };

  const removeItem = (index: number) => {
    setSaleItems((currentItems) => currentItems.filter((_, i) => i !== index));
  };

  const addItem = (item: SaleItem) => {
    setSaleItems((currentItems) => [...currentItems, item]);
  };

  const addToList = (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();

    if (!productName || quantityPerProduct <= 0 || sellingPricePerProduct <= 0) {
      return;
    }

    if (quantityPerProduct > availableStock) {
      showAlert(
        "warning",
        "Insufficient Stock",
        `Only ${availableStock} units of "${productName}" are available in stock.`
      );
      return;
    }

    const productExists = saleItems.some((item) => item.product_name === productName);
    if (productExists) {
      showAlert('warning', 'Duplicate Item', `"${productName}" is already in the invoice. Please pick a different product.`);
      return;
    }

    const customerPrice = customerPrices.get(stock?.product_id ?? 0);
    const finalSellingPrice = customerPrice !== undefined ? customerPrice : sellingPricePerProduct;

    const newItem: SaleItem = {
      product_id: stock?.product_id ?? 0,
      product_name: productName,
      quantity: quantityPerProduct,
      selling_price: finalSellingPrice,
      total: Math.round(quantityPerProduct * finalSellingPrice * 100) / 100,
    };

    setSaleItems((currentItems) => [...currentItems, newItem]);
    setProductName("");
    setQuantityPerProduct(0);
    setSellingPricePerProduct(0);
    setIsPopupOpen(false);
  };

  const handleSubmitInvoice = async () => {
    if (!customerName) {
      showAlert('warning', 'Missing Customer', 'Please select a customer before posting the invoice.');
      return;
    }
    if (!saleDate) {
      showAlert('warning', 'Missing Date', 'Please select an invoice date before posting.');
      return;
    }
    if (saleItems.length === 0) {
      showAlert('warning', 'Empty Invoice', 'Please add at least one product before saving.');
      return;
    }

    setIsSubmitting(true);

    try {
      const result = await apiSend<{ sale_id: number }>("/api/sales/save-sales", "POST", {
        customer_id: customerId ?? undefined,
        customer_name: customerName,
        sale_date: saleDate,
        items: saleItems.map((item) => ({
          product_id: item.product_id || undefined,
          product_name: item.product_name,
          quantity: item.quantity,
          selling_price: item.selling_price,
        })),
      });
      showAlert('success', 'Invoice Posted Successfully!', `Invoice #${result.sale_id} for ${customerName} has been saved and stock updated.`);

      setSaleItems([]);
      setCustomerName("");
      setCustomerId(null);
      setSaleDate("");
      await fetchStock();
    } catch (error) {
      showAlert('error', isNetworkError(error) ? 'Network Error' : 'Save Failed', errorMessage(error));
    } finally {
      setIsSubmitting(false);
    }
  };

  return (
    <main className="min-h-screen bg-slate-950 text-slate-100 pb-4">
      <div className="absolute inset-0 bg-indigo-950/20 pointer-events-none" />
      {alert}
      <SalesNavigation />
      
      <div className="max-w-full mx-auto px-3 sm:px-4 lg:px-6">
        {/* Compact Header: One line only, no scrolling */}
        <header className="bg-slate-900/95 border-b border-slate-800 rounded-t-xl p-3 mb-2">
          <div className="flex items-center justify-between gap-2">
            <h1 className="text-xl font-bold text-slate-100 tracking-tight">Sales Invoice</h1>
          </div>
        </header>

        {/* Main Content: Compact grid */}
        <section className="bg-slate-900/95 border border-slate-800 rounded-xl p-3 space-y-3">
          <SalesInvoice
            items={saleItems}
            onRemoveItem={removeItem}
            onAddItem={addItem}
            onShowAlert={showModal}
            customerName={customerName}
            saleDate={saleDate}
            onCustomerChange={(name, id) => {
              setCustomerName(name);
              setCustomerId(id ?? null);
            }}
            onSaleDateChange={setSaleDate}
            stockItems={stockItems}
            customerPrices={customerPrices}
          />
          
          {/* Big CTA at bottom - prominent but compact */}
          {saleItems.length > 0 && (
            <button
              onClick={handleSubmitInvoice}
              disabled={isSubmitting || saleItems.length === 0}
              className="w-full bg-indigo-600 hover:bg-indigo-500 text-white font-bold py-2.5 rounded-lg px-4 text-sm transition-all shadow-sm flex items-center justify-center gap-2 cursor-pointer"
            >
              {isSubmitting ? (
                <>
                  <span className="animate-spin w-3 h-3 border-2 border-white border-t-transparent rounded-full" />
                  Saving…
                </>
              ) : (
                <>
                  <span>✓</span>
                  <span>Save Invoice & Confirm Sale</span>
                </>
              )}
            </button>
          )}
        </section>
      </div>
    </main>
  );
}
