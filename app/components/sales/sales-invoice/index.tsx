"use client";

import React from "react";
import { formatMoney } from "@/app/lib/format";
import { useResource } from "@/app/lib/use-resource";
import type { AlertVariant } from "@/app/components/ui/custom-alert";

export interface SaleItem {
  product_id?: number;
  product_name: string;
  quantity: number;
  selling_price: number;
  total: number;
}

interface StockItem {
  product_id: number;
  product_name: string;
  quantity: number;
  unit_price: number | null;
  is_active: boolean;
}

interface Customer {
  customer_id: number;
  customer_name: string;
}

interface SalesInvoiceProps {
  items: SaleItem[];
  onAddItem: (item: SaleItem) => void;
  onRemoveItem: (index: number) => void;
  onShowAlert: (variant: AlertVariant, title: string, message: string) => void;
  customerName: string;
  saleDate: string;
  onCustomerChange: (customerName: string, customerId?: number) => void;
  onSaleDateChange: (saleDate: string) => void;
  stockItems: StockItem[];
  customerPrices: Map<number, number>;
}

export default function SalesInvoice({
  items,
  onAddItem,
  onRemoveItem,
  onShowAlert,
  customerName,
  saleDate,
  onCustomerChange,
  onSaleDateChange,
  stockItems,
  customerPrices,
}: SalesInvoiceProps) {
  const customers = useResource<Customer[]>("/api/customers");
  
  // Local state for the inline row being added
  const [selectedProduct, setSelectedProduct] = React.useState("");
  const [quantity, setQuantity] = React.useState<number>(1);
  const [unitPrice, setUnitPrice] = React.useState<number>(0);

  const grandTotal = items.reduce((sum, item) => sum + item.total, 0);

  const handleProductSelect = (productName: string) => {
    setSelectedProduct(productName);
    const stock = stockItems.find((s) => s.product_name === productName);
    if (stock) {
      const custPrice = customerPrices.get(stock.product_id);
      setUnitPrice(custPrice !== undefined ? custPrice : (stock.unit_price ?? 0));
    } else {
      setUnitPrice(0);
    }
  };

  const handleAddInlineRow = () => {
    if (!selectedProduct || quantity <= 0 || unitPrice <= 0) return;
    
    // Prevent adding the same product twice
    const productExists = items.some((item) => item.product_name === selectedProduct);
    if (productExists) {
      onShowAlert('warning', 'Product Already Added', `"${selectedProduct}" is already in this invoice. Remove it first if you want to update the quantity.`);
      return;
    }
    
    const stock = stockItems.find((s) => s.product_name === selectedProduct);
    
    onAddItem({
      product_id: stock?.product_id,
      product_name: selectedProduct,
      quantity,
      selling_price: unitPrice,
      total: Math.round(quantity * unitPrice * 100) / 100,
    });

    // Reset inline row
    setSelectedProduct("");
    setQuantity(1);
    setUnitPrice(0);
  };

  return (
    <div className="space-y-4 max-w-5xl mx-auto">
      {/* Top Bar: Customer & Date (Compact & Single View) */}
      <div className="bg-slate-900/90 border border-slate-800 rounded-xl p-4 shadow-sm grid grid-cols-1 sm:grid-cols-2 gap-4 items-center">
        <div>
          <label htmlFor="customer" className="block text-[11px] font-bold uppercase tracking-wider text-slate-400 mb-1">
            Customer <span className="text-rose-400">*</span>
          </label>
          {customers.loading ? (
            <div className="py-2 px-3 bg-slate-950 border border-slate-800 rounded-lg text-slate-400 text-xs">Loading…</div>
          ) : (
            <select
              id="customer"
              value={customerName}
              onChange={(e) => {
                const name = e.target.value;
                const cust = (customers.data ?? []).find((c) => c.customer_name === name);
                onCustomerChange(name, cust?.customer_id);
              }}
              className="w-full px-3 py-2 border border-slate-700 rounded-lg bg-slate-950 text-white text-xs font-semibold focus:outline-none focus:border-indigo-500"
              required
            >
              <option value="">— Select Customer —</option>
              {(customers.data ?? []).map((c) => (
                <option key={c.customer_id} value={c.customer_name}>
                  {c.customer_name}
                </option>
              ))}
            </select>
          )}
        </div>

        <div>
          <label className="block text-[11px] font-bold uppercase tracking-wider text-slate-400 mb-1">
            Invoice Date <span className="text-rose-400">*</span>
          </label>
          <input
            type="date"
            value={saleDate}
            onChange={(e) => onSaleDateChange(e.target.value)}
            className="w-full px-3 py-2 border border-slate-700 rounded-lg bg-slate-950 text-white text-xs font-semibold focus:outline-none focus:border-indigo-500"
            required
          />
        </div>
      </div>

      {/* Table Section with Inline Row Addition */}
      <div className="bg-slate-900/90 border border-slate-800 rounded-xl p-4 shadow-sm">
        <div className="flex items-center justify-between mb-3">
          <h3 className="text-xs font-bold uppercase tracking-wider text-slate-400">Invoice Items</h3>
          <span className="text-xs font-mono text-indigo-400 font-semibold">{items.length} items added</span>
        </div>

        <div className="overflow-hidden rounded-lg border border-slate-800 bg-slate-950">
          <table className="w-full text-xs text-left border-collapse">
            <thead>
              <tr className="bg-slate-900/80 text-slate-400 uppercase text-[10px] font-bold tracking-wider border-b border-slate-800">
                <th className="py-2.5 px-3 text-center w-10">#</th>
                <th className="py-2.5 px-3">Product Name</th>
                <th className="py-2.5 px-3 text-right w-20">Qty</th>
                <th className="py-2.5 px-3 text-right w-28">Unit Price</th>
                <th className="py-2.5 px-3 text-right w-28">Total</th>
                <th className="py-2.5 px-3 text-center w-20">Action</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-800/60">
              {items.map((item, index) => (
                <tr key={`${item.product_name}-${index}`} className="hover:bg-slate-900/40 text-slate-200">
                  <td className="py-2 px-3 text-center text-slate-500 font-mono">{index + 1}</td>
                  <td className="py-2 px-3 font-semibold text-white">{item.product_name}</td>
                  <td className="py-2 px-3 text-right font-mono font-bold text-indigo-300">{item.quantity}</td>
                  <td className="py-2 px-3 text-right font-mono text-slate-400">{formatMoney(item.selling_price)}</td>
                  <td className="py-2 px-3 text-right font-mono font-bold text-emerald-400">{formatMoney(item.total)}</td>
                  <td className="py-2 px-3 text-center">
                    <button
                      type="button"
                      onClick={() => onRemoveItem(index)}
                      className="px-2 py-1 bg-rose-500/10 hover:bg-rose-500/20 text-rose-400 rounded text-[11px] font-semibold transition-all cursor-pointer"
                    >
                      Delete
                    </button>
                  </td>
                </tr>
              ))}

              {/* Inline Row Addition Row */}
              <tr className="bg-indigo-950/20 border-t-2 border-indigo-500/30">
                <td className="py-2.5 px-3 text-center text-indigo-400 font-bold">+</td>
                <td className="py-2.5 px-3">
                  <select
                    value={selectedProduct}
                    onChange={(e) => handleProductSelect(e.target.value)}
                    className="w-full px-2.5 py-1.5 border border-indigo-500/40 rounded bg-slate-900 text-white text-xs font-medium focus:outline-none focus:border-indigo-400 cursor-pointer"
                  >
                    <option value="">— Select product to add —</option>
                    {stockItems.map((p) => (
                      <option key={p.product_id} value={p.product_name} disabled={p.quantity <= 0}>
                        {p.product_name} ({p.quantity > 0 ? `${p.quantity} avail` : 'out'})
                      </option>
                    ))}
                  </select>
                </td>
                <td className="py-2.5 px-3 text-right">
                  <input
                    type="number"
                    value={quantity > 0 ? quantity : ''}
                    onChange={(e) => setQuantity(Number(e.target.value))}
                    min="1"
                    className="w-full px-2 py-1.5 border border-indigo-500/40 rounded bg-slate-900 text-white text-xs font-mono text-right font-bold focus:outline-none"
                    placeholder="1"
                  />
                </td>
                <td className="py-2.5 px-3 text-right">
                  <input
                    type="number"
                    step="0.01"
                    value={unitPrice > 0 ? unitPrice : ''}
                    onChange={(e) => setUnitPrice(Number(e.target.value))}
                    min="0.01"
                    className="w-full px-2 py-1.5 border border-indigo-500/40 rounded bg-slate-900 text-white text-xs font-mono text-right font-bold focus:outline-none"
                    placeholder="0.00"
                  />
                </td>
                <td className="py-2.5 px-3 text-right font-mono text-xs font-bold text-slate-300">
                  {formatMoney(quantity * unitPrice)}
                </td>
                <td className="py-2.5 px-3 text-center">
                  <button
                    type="button"
                    onClick={handleAddInlineRow}
                    disabled={!selectedProduct || quantity <= 0 || unitPrice <= 0}
                    className="w-full px-3 py-1.5 bg-indigo-600 hover:bg-indigo-500 disabled:opacity-40 text-white rounded text-xs font-bold transition-all cursor-pointer shadow-sm flex items-center justify-center gap-1"
                  >
                    <span>+ Add</span>
                  </button>
                </td>
              </tr>
            </tbody>
          </table>
        </div>
      </div>

      {/* Summary Footer */}
      <div className="bg-slate-900 border border-slate-800 rounded-xl p-4 flex items-center justify-between shadow-sm">
        <div>
          <span className="text-[11px] font-bold uppercase tracking-wider text-slate-400">Grand Total Due</span>
          <p className="text-xs text-slate-400">Includes all added line items</p>
        </div>
        <div className="text-right">
          <p className="text-2xl font-black text-transparent bg-gradient-to-r from-emerald-400 to-teal-300 bg-clip-text font-mono">
            {formatMoney(grandTotal)}
          </p>
        </div>
      </div>
    </div>
  );
}
