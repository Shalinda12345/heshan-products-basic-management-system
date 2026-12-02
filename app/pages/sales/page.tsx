'use client';
import React, { useState, useEffect } from 'react';
import AddSalesPopup from '@/app/components/sales/add-sales-popup';
import SalesNavigation from '@/app/components/sales/sales-navigation';
import SalesInvoice from '@/app/components/sales/sales-invoice';
import { useAlert } from '@/app/components/ui/custom-alert';
import { apiGet, apiSend, errorMessage, isNetworkError } from '@/app/lib/api-client';
import { formatMoney } from '@/app/lib/format';
import { useLiveRefresh } from '@/app/lib/use-live-refresh';

type SaleItem = {
  product_id: number;
  product_name: string;
  quantity: number;
  selling_price: number;
  total: number;
};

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
  // Customer-specific selling prices: product_id -> selling_price
  const [customerPrices, setCustomerPrices] = useState<Map<number, number>>(new Map());
  const [isSubmitting, setIsSubmitting] = useState(false);
  const { show: showAlert, alert } = useAlert();
  const [stockItems, setStockItems] = useState<StockItem[]>([]);

  // Returns why the stock levels couldn't be loaded, or null once they are
  const fetchStock = async (): Promise<string | null> => {
    try {
      const data = await apiGet<StockItem[]>("/api/stock", { background: true });
      // Inactive products are no longer sold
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
      // Without stock levels there are no products to sell, so say why
      if (problem) showAlert('error', 'Could Not Load Products', problem);
    }

    loadData();
  }, [showAlert]);

  // Fetch customer-specific prices when customer selection changes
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

  // While the product picker is open, keep its quantities current as other people sell or receive stock
  useLiveRefresh(fetchStock, 10000, isPopupOpen && !loading);

  const stock = stockItems.find(
    (item) => item.product_name === productName
  );

  const availableStock = stock?.quantity ?? 0;


  const handleClick = () => {
    setIsPopupOpen(true);
    // Check against the latest levels, not the ones loaded when the page opened
    fetchStock();
  };

  const handleClosePopup = () => {
    setIsPopupOpen(false);
  };

  const removeItem = (index: number) => {
    setSaleItems((currentItems) => currentItems.filter((_, i) => i !== index));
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

    // Check if product already exists in the list
    const productExists = saleItems.some((item) => item.product_name === productName);
    if (productExists) {
      showAlert('warning', 'Duplicate Item', `"${productName}" is already in the invoice. Please select a different product.`);
      return;
    }

    // Use customer-specific price if configured, otherwise fall back to the default price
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
      // The server works out the line totals and the grand total itself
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
      showAlert('success', 'Invoice Posted', `Invoice #${result.sale_id} for ${customerName} has been saved and the stock updated.`);

      setSaleItems([]);
      setCustomerName("");
      setCustomerId(null);
      setSaleDate("");

      // Check the next sale against the new quantities
      await fetchStock();
    } catch (error) {
      showAlert('error', isNetworkError(error) ? 'Network Error' : 'Save Failed', errorMessage(error));
    } finally {
      setIsSubmitting(false);
    }
  };

  return (
    <main className="page-wrapper">
      <div className="page-glow" />
      {alert}
      <SalesNavigation />
      <div className="page-content max-w-7xl mx-auto space-y-8 py-10 px-4 sm:px-6 lg:px-8">

        {/* Header Section */}
        <div className="flex flex-col md:flex-row md:items-center md:justify-between section-divider pb-6 gap-4">
          <div>
            <h1 className="text-4xl font-bold text-slate-100">
              💼 Sales Management
            </h1>
            <p className="text-slate-500 dark:text-slate-400 mt-2 text-sm">
              Create business invoices, and Add new transactions.
            </p>
          </div>
          <div>
            <button
              onClick={handleClick}
              disabled={loading}
              className="inline-flex items-center gap-2.5 px-6 py-3.5 bg-gradient-to-r from-blue-600 to-indigo-600 dark:from-blue-500 dark:to-indigo-500 hover:from-blue-700 hover:to-indigo-700 disabled:opacity-50 disabled:cursor-not-allowed text-white font-semibold rounded-xl shadow-lg shadow-blue-500/10 hover:shadow-xl hover:shadow-blue-500/20 transform hover:-translate-y-0.5 active:translate-y-0 transition-all duration-200"
            >
              <svg className="w-5 h-5" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2.5}>
                <path strokeLinecap="round" strokeLinejoin="round" d="M12 4.5v15m7.5-7.5h-15" />
              </svg>
              <span>Add Invoice Item</span>
            </button>
          </div>
        </div>

        {/* Popup Modal */}
        <AddSalesPopup isOpen={isPopupOpen} onClose={handleClosePopup}>
          <div>
            <div className="flex items-center gap-3 mb-6">
              <div className="flex items-center justify-center w-10 h-10 rounded-xl bg-blue-50 dark:bg-blue-900/30 text-blue-600 dark:text-blue-400">
                <svg className="w-5 h-5" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
                  <path strokeLinecap="round" strokeLinejoin="round" d="M20 7l-8-4-8 4m16 0l-8 4m8-4v10l-8 4m0-10L4 7m8 4v10M4 7v10l8 4" />
                </svg>
              </div>
              <h2 className="text-2xl font-bold text-slate-800 dark:text-white">Add Sale Item</h2>
            </div>

            <form onSubmit={addToList} className="space-y-5">
              <div>
                <label className="block text-xs font-bold uppercase tracking-wider text-slate-400 dark:text-slate-500 mb-2">
                  Product Name
                </label>
                {loading ? (
                  <p className="text-slate-500 py-3 text-sm animate-pulse">Loading products...</p>
                ) : (
                  <select
                    value={productName}
                    onChange={(e) => {
                      setProductName(e.target.value);
                      const selected = stockItems.find((item) => item.product_name === e.target.value);
                      const customerPrice = selected ? customerPrices.get(selected.product_id) : undefined;
                      const price = customerPrice !== undefined ? customerPrice : selected?.unit_price;
                      setSellingPricePerProduct(price && price > 0 ? price : 0);
                    }}
                    className="w-full px-4 py-3 border border-slate-800 rounded-xl focus:outline-none focus:border-blue-500 focus:ring-2 focus:ring-blue-900/30 bg-slate-900 text-white transition-all text-sm font-medium"
                    required
                  >
                    <option value="">Select a product</option>
                    {stockItems.map((product) => (
                      <option key={product.product_id} value={product.product_name} disabled={product.quantity <= 0}>
                        {product.product_name} ({product.quantity > 0 ? `${product.quantity} in stock` : 'out of stock'})
                      </option>
                    ))}
                  </select>
                )}
              </div>

              {stock && (
                <p className={`-mt-3 text-xs font-medium ${availableStock > 0 ? 'text-slate-400' : 'text-rose-400'}`}>
                  Available now: <span className="font-bold text-white">{availableStock}</span> units
                </p>
              )}

              <div className="grid grid-cols-2 gap-4">
                <div>
                  <label className="block text-xs font-bold uppercase tracking-wider text-slate-400 dark:text-slate-500 mb-2">
                    Quantity
                  </label>
                  <input
                    type="number"
                    value={quantityPerProduct > 0 ? quantityPerProduct : ''}
                    onChange={(e) => setQuantityPerProduct(Number(e.target.value))}
                    className="w-full px-4 py-3 border border-slate-800 rounded-xl focus:outline-none focus:border-blue-500 focus:ring-2 focus:ring-blue-900/30 bg-slate-900 text-white transition-all text-sm font-medium"
                    placeholder="0"
                    min="1"
                    required
                  />
                </div>
                <div>
                  <label className="block text-xs font-bold uppercase tracking-wider text-slate-400 dark:text-slate-500 mb-2">
                    Unit Price (Rs.)
                  </label>
                  <input
                    type="number"
                    step="0.01"
                    value={sellingPricePerProduct > 0 ? sellingPricePerProduct : ''}
                    onChange={(e) => setSellingPricePerProduct(Number(e.target.value))}
                    className="w-full px-4 py-3 border border-slate-800 rounded-xl focus:outline-none focus:border-blue-500 focus:ring-2 focus:ring-blue-900/30 bg-slate-900 text-white transition-all text-sm font-medium"
                    placeholder="0.00"
                    min="0.01"
                    required
                  />
                </div>
              </div>

              {quantityPerProduct > 0 && sellingPricePerProduct > 0 && (
                <div className="p-3.5 bg-blue-50/50 dark:bg-blue-950/20 border border-blue-100/50 dark:border-blue-900/30 rounded-xl flex items-center justify-between text-sm">
                  <span className="text-slate-500 dark:text-slate-400">Subtotal Preview:</span>
                  <span className="font-bold text-blue-600 dark:text-blue-400">
                    {formatMoney(quantityPerProduct * sellingPricePerProduct)}
                  </span>
                </div>
              )}

              <div className="grid grid-cols-2 gap-3 pt-2">
                <button
                  type="button"
                  onClick={handleClosePopup}
                  className="w-full px-4 py-3 bg-slate-100 hover:bg-slate-200 dark:bg-slate-700/60 dark:hover:bg-slate-700 text-slate-700 dark:text-slate-200 font-semibold rounded-xl transition-all duration-200 text-sm active:scale-95"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  className="w-full px-4 py-3 bg-gradient-to-r from-emerald-500 to-teal-600 hover:from-emerald-600 hover:to-teal-700 text-white font-semibold rounded-xl shadow-md hover:shadow-lg transform active:scale-95 transition-all duration-200 text-sm"
                >
                  Add to Invoice
                </button>
              </div>
            </form>
          </div>
        </AddSalesPopup>

        {/* Main Content Card */}
        <div className="glass-card rounded-2xl p-6 sm:p-8">
          <SalesInvoice
            items={saleItems}
            onRemoveItem={removeItem}
            customerName={customerName}
            saleDate={saleDate}
            onCustomerChange={(name, id) => {
              setCustomerName(name);
              setCustomerId(id ?? null);
            }}
            onSaleDateChange={setSaleDate}
          />

          {/* Confirm Sale Button */}
          {saleItems.length > 0 && (
            <div className="mt-8 pt-6 border-t border-slate-800/60">
              <button
                onClick={handleSubmitInvoice}
                disabled={isSubmitting || saleItems.length === 0}
                className="w-full px-6 py-4 bg-gradient-to-r from-emerald-600 to-teal-600 hover:from-emerald-700 hover:to-teal-700 disabled:opacity-50 disabled:cursor-not-allowed text-white font-bold text-lg rounded-xl shadow-lg hover:shadow-xl transform active:scale-[0.99] transition-all duration-200 flex items-center justify-center gap-2 cursor-pointer"
              >
                {isSubmitting ? (
                  <>
                    <svg className="animate-spin -ml-1 mr-3 h-5.5 w-5.5 text-white" fill="none" viewBox="0 0 24 24">
                      <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4" />
                      <path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4zm2 5.291A7.962 7.962 0 014 12H0c0 3.042 1.135 5.824 3 7.938l3-2.647z" />
                    </svg>
                    <span>Processing Transaction...</span>
                  </>
                ) : (
                  <>
                    <svg className="w-5 h-5" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2.5}>
                      <path strokeLinecap="round" strokeLinejoin="round" d="M9 12l2 2 4-4m6 2a9 9 0 11-18 0 9 9 0 0118 0z" />
                    </svg>
                    <span>Post Invoice & Confirm Sale</span>
                  </>
                )}
              </button>
            </div>
          )}
        </div>
      </div>
    </main>
  );
}