'use client';

import { useState } from 'react';
import ManageNavigation from '@/app/components/admin/manage-navigation';
import { PageHeader, PageShell, Card, LoadingRows, TableMessage, tableClasses as t } from '@/app/components/ui/page-shell';
import { Button, Field, Toggle, filterClass, inputClass } from '@/app/components/ui/form';
import { ActiveBadge, Notice } from '@/app/components/ui/feedback';
import Modal from '@/app/components/ui/modal';
import { apiSend, errorMessage } from '@/app/lib/api-client';
import { useResource } from '@/app/lib/use-resource';
import { formatAmount, formatDate } from '@/app/lib/format';

interface Customer {
    customer_id: number;
    customer_name: string;
    phone: string | null;
    address: string | null;
    is_active: boolean;
    invoices: number;
    total_sales: number;
    last_purchase: string | null;
}

interface Product {
    product_id: number;
    product_name: string;
    unit_price: number | null;
}

interface CustomerPrice {
    id: number;
    customer_id: number;
    product_id: number;
    selling_price: number;
}

interface FormState {
    customer_name: string;
    phone: string;
    address: string;
}

const EMPTY: FormState = { customer_name: '', phone: '', address: '' };

export default function CustomersAdminPage() {
    const customers = useResource<Customer[]>('/api/customers?with_activity=1');
    const products = useResource<Product[]>('/api/products');
    const [search, setSearch] = useState('');
    const [showInactive, setShowInactive] = useState(false);
    const [editing, setEditing] = useState<Customer | 'new' | null>(null);
    const [pricingCustomer, setPricingCustomer] = useState<Customer | null>(null);
    const [customerPrices, setCustomerPrices] = useState<CustomerPrice[]>([]);
    const [selectedProduct, setSelectedProduct] = useState<string>('');
    const [customPrice, setCustomPrice] = useState<string>('');
    const [form, setForm] = useState<FormState>(EMPTY);
    const [saving, setSaving] = useState(false);
    const [formError, setFormError] = useState<string | null>(null);
    const [notice, setNotice] = useState<{ tone: 'success' | 'error'; text: string } | null>(null);

    const rows = (customers.data ?? [])
        .filter((c) => showInactive || c.is_active)
        .filter((c) => `${c.customer_name} ${c.phone ?? ''} ${c.address ?? ''}`.toLowerCase().includes(search.trim().toLowerCase()));

    const open = (customer: Customer | 'new') => {
        setForm(customer === 'new' ? EMPTY : { customer_name: customer.customer_name, phone: customer.phone ?? '', address: customer.address ?? '' });
        setFormError(null);
        setEditing(customer);
    };

    const openPricing = async (customer: Customer) => {
        setPricingCustomer(customer);
        setSelectedProduct('');
        setCustomPrice('');
        try {
            const res = await fetch(`/api/customers/${customer.customer_id}/prices`);
            if (res.ok) {
                const data = await res.json();
                setCustomerPrices(data);
            }
        } catch {
            setCustomerPrices([]);
        }
    };

    const save = async (e: React.FormEvent) => {
        e.preventDefault();
        setSaving(true);
        setFormError(null);
        try {
            if (editing === 'new') {
                await apiSend('/api/customers', 'POST', form);
                setNotice({ tone: 'success', text: `Added "${form.customer_name.trim()}". They can now be chosen on invoices.` });
            } else if (editing && typeof editing !== 'string') {
                await apiSend(`/api/customers/${editing.customer_id}`, 'PATCH', form);
                setNotice({ tone: 'success', text: `Saved "${form.customer_name.trim()}".` });
            }
            setEditing(null);
            customers.reload();
        } catch (error) {
            setFormError(errorMessage(error));
        } finally {
            setSaving(false);
        }
    };

    const setActive = async (customer: Customer, active: boolean) => {
        try {
            await apiSend(`/api/customers/${customer.customer_id}`, 'PATCH', { is_active: active });
            setNotice({ tone: 'success', text: `"${customer.customer_name}" is now ${active ? 'active' : 'inactive'}.` });
            customers.reload();
        } catch (error) {
            setNotice({ tone: 'error', text: errorMessage(error) });
        }
    };

    const handleSavePrice = async (e: React.FormEvent) => {
        e.preventDefault();
        if (!pricingCustomer || !selectedProduct) return;
        try {
            await apiSend(`/api/customers/${pricingCustomer.customer_id}/prices`, 'PATCH', {
                product_id: Number(selectedProduct),
                selling_price: Number(customPrice),
            });
            setNotice({ tone: 'success', text: 'Saved custom product price.' });
            setSelectedProduct('');
            setCustomPrice('');
            const res = await fetch(`/api/customers/${pricingCustomer.customer_id}/prices`);
            if (res.ok) {
                setCustomerPrices(await res.json());
            }
        } catch (error) {
            setNotice({ tone: 'error', text: errorMessage(error) });
        }
    };

    const handleDeletePrice = async (product_id: number) => {
        if (!pricingCustomer) return;
        try {
            await apiSend(`/api/customers/${pricingCustomer.customer_id}/prices?product_id=${product_id}`, 'DELETE');
            setNotice({ tone: 'success', text: 'Removed custom product price.' });
            const res = await fetch(`/api/customers/${pricingCustomer.customer_id}/prices`);
            if (res.ok) {
                setCustomerPrices(await res.json());
            }
        } catch (error) {
            setNotice({ tone: 'error', text: errorMessage(error) });
        }
    };

    return (
        <PageShell nav={<ManageNavigation />}>
            <PageHeader
                title="Customers"
                description="Who you invoice. Configure customer-specific product selling prices."
                actions={<Button onClick={() => open('new')}>+ Add customer</Button>}
            />

            {notice && <Notice tone={notice.tone} onDismiss={() => setNotice(null)}>{notice.text}</Notice>}
            {customers.error && <Notice tone="error" title="Could not load customers">{customers.error}</Notice>}

            <Card>
                <div className="flex flex-col sm:flex-row sm:items-center gap-3 mb-5">
                    <input type="search" placeholder="Search customers…" aria-label="Search customers" value={search} onChange={(e) => setSearch(e.target.value)} className={`${filterClass} sm:w-72`} />
                    <Toggle checked={showInactive} onChange={setShowInactive} label="Show inactive" />
                </div>
                <div className={t.wrapper}>
                    <table className={t.table} aria-label="Customers">
                        <thead>
                            <tr className={t.head}>
                                <th className={t.th}>Customer</th>
                                <th className={t.th}>Phone</th>
                                <th className={`${t.th} text-right`}>Invoices</th>
                                <th className={`${t.th} text-right`}>Total sales (Rs.)</th>
                                <th className={t.th}>Last purchase</th>
                                <th className={t.th}>Status</th>
                                <th className={`${t.th} text-right`}>Actions</th>
                            </tr>
                        </thead>
                        <tbody className={`${t.body} ${customers.loading && customers.data ? 'opacity-60' : ''}`}>
                            {!customers.data && customers.loading ? (
                                <LoadingRows colSpan={7} />
                            ) : rows.length === 0 ? (
                                <TableMessage colSpan={7} title="No customers" hint={search ? 'Nothing matches the search.' : 'Add a customer to start invoicing.'} />
                            ) : rows.map((c) => (
                                <tr key={c.customer_id} className={`${t.row} ${c.is_active ? '' : 'opacity-60'}`}>
                                    <td className={t.td}>
                                        <p className="font-semibold text-white">{c.customer_name}</p>
                                        {c.address && <p className="text-xs text-slate-400">{c.address}</p>}
                                    </td>
                                    <td className={`${t.td} whitespace-nowrap`}>{c.phone ?? <span className="text-slate-400">—</span>}</td>
                                    <td className={t.num}>{c.invoices.toLocaleString()}</td>
                                    <td className={t.num}>{formatAmount(c.total_sales)}</td>
                                    <td className={`${t.td} whitespace-nowrap`}>{c.last_purchase ? formatDate(c.last_purchase) : <span className="text-slate-400">Never</span>}</td>
                                    <td className={t.td}><ActiveBadge active={c.is_active} /></td>
                                    <td className={`${t.td} text-right whitespace-nowrap`}>
                                        <Button variant="ghost" size="sm" onClick={() => openPricing(c)}>Prices</Button>
                                        <Button variant="ghost" size="sm" onClick={() => open(c)}>Edit</Button>
                                        <Button variant="ghost" size="sm" onClick={() => setActive(c, !c.is_active)}>{c.is_active ? 'Deactivate' : 'Activate'}</Button>
                                    </td>
                                </tr>
                            ))}
                        </tbody>
                    </table>
                </div>
            </Card>

            {/* Customer Add/Edit Modal */}
            <Modal
                open={editing !== null}
                title={editing === 'new' ? 'Add customer' : 'Edit customer'}
                description={editing === 'new' ? undefined : 'Past invoices keep the name they were issued to; reports follow the customer.'}
                onClose={() => setEditing(null)}
                footer={
                    <>
                        <Button variant="secondary" onClick={() => setEditing(null)}>Cancel</Button>
                        <Button type="submit" form="customer-form" busy={saving}>{editing === 'new' ? 'Add customer' : 'Save changes'}</Button>
                    </>
                }
            >
                {editing !== null && (
                    <form id="customer-form" onSubmit={save} className="space-y-4">
                        {formError && <Notice tone="error">{formError}</Notice>}
                        <Field label="Customer name">
                            {(id) => <input id={id} className={inputClass} value={form.customer_name} onChange={(e) => setForm({ ...form, customer_name: e.target.value })} required maxLength={255} />}
                        </Field>
                        <Field label="Phone" hint="Optional">
                            {(id) => <input id={id} type="tel" className={inputClass} value={form.phone} onChange={(e) => setForm({ ...form, phone: e.target.value })} maxLength={50} />}
                        </Field>
                        <Field label="Address" hint="Optional">
                            {(id) => <input id={id} className={inputClass} value={form.address} onChange={(e) => setForm({ ...form, address: e.target.value })} maxLength={255} />}
                        </Field>
                    </form>
                )}
            </Modal>

            {/* Pricing Modal */}
            <Modal
                open={pricingCustomer !== null}
                title={`Product Prices for ${pricingCustomer?.customer_name ?? ''}`}
                description="Set specific selling prices for products when selling to this customer. If not set, the default product price is used."
                onClose={() => setPricingCustomer(null)}
            >
                {pricingCustomer !== null && (
                    <div className="space-y-6">
                        <form onSubmit={handleSavePrice} className="flex gap-2 items-end">
                            <div className="flex-1">
                                <label htmlFor="customer-product" className="block text-xs font-medium text-slate-400 mb-1">Product</label>
                                <select id="customer-product" 
                                    className={inputClass}
                                    value={selectedProduct}
                                    onChange={(e) => {
                                        setSelectedProduct(e.target.value);
                                        const p = (products.data ?? []).find(prod => String(prod.product_id) === e.target.value);
                                        if (p && p.unit_price !== null) {
                                            setCustomPrice(String(p.unit_price));
                                        }
                                    }}
                                    required
                                >
                                    <option value="">Select product...</option>
                                    {(products.data ?? []).map(p => (
                                        <option key={p.product_id} value={p.product_id}>
                                            {p.product_name} {p.unit_price !== null ? `(Default: Rs. ${p.unit_price})` : ''}
                                        </option>
                                    ))}
                                </select>
                            </div>
                            <div className="w-36">
                                <label htmlFor="customer-custom-price" className="block text-xs font-medium text-slate-400 mb-1">Custom Price (Rs.)</label>
                                <input id="customer-custom-price" 
                                    type="number" 
                                    step="0.01" 
                                    className={inputClass} 
                                    value={customPrice} 
                                    onChange={(e) => setCustomPrice(e.target.value)} 
                                    placeholder="0.00"
                                    required 
                                />
                            </div>
                            <Button type="submit">Set Price</Button>
                        </form>

                        <div className="border-t border-slate-700 pt-4">
                            <h4 className="text-sm font-semibold mb-3">Configured Prices</h4>
                            {customerPrices.length === 0 ? (
                                <p className="text-sm text-slate-400">No custom prices configured for this customer. Default product prices will be used.</p>
                            ) : (
                                <table className="w-full text-sm">
                                    <thead>
                                        <tr className="border-b border-slate-700 text-slate-400 text-left">
                                            <th className="pb-2">Product</th>
                                            <th className="pb-2 text-right">Selling Price (Rs.)</th>
                                            <th className="pb-2 text-right">Actions</th>
                                        </tr>
                                    </thead>
                                    <tbody>
                                        {customerPrices.map(cp => {
                                            const p = (products.data ?? []).find(prod => prod.product_id === cp.product_id);
                                            return (
                                                <tr key={cp.id} className="border-b border-slate-800">
                                                    <td className="py-2">{p?.product_name ?? `Product #${cp.product_id}`}</td>
                                                    <td className="py-2 text-right">{formatAmount(cp.selling_price)}</td>
                                                    <td className="py-2 text-right">
                                                        <Button variant="ghost" size="sm" onClick={() => handleDeletePrice(cp.product_id)}>Remove</Button>
                                                    </td>
                                                </tr>
                                            );
                                        })}
                                    </tbody>
                                </table>
                            )}
                        </div>
                    </div>
                )}
            </Modal>
        </PageShell>
    );
}
