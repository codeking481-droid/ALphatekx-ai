import React, { useEffect, useState } from "react";
import { Loader2 } from "lucide-react";
import PageContainer from "@/components/layout/PageContainer";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { api } from "@/api/client";
import { useAuth } from "@/lib/AuthContext";

const CATEGORIES = ["general", "business", "technology", "education", "beauty", "health_wellness", "finance", "travel", "food", "entertainment", "sports", "home", "shopping"];

function money(micros) {
  return `$${(Number(micros || 0) / 1_000_000).toFixed(2)}`;
}

export default function Advertise() {
  const { accountStatus } = useAuth();
  const [data, setData] = useState(null);
  const [adminCampaigns, setAdminCampaigns] = useState([]);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [form, setForm] = useState({
    businessName: "", contactEmail: "", headline: "", description: "",
    ctaLabel: "Learn more", destinationUrl: "https://", pricingModel: "cpc",
    bidDollars: "0.50", budgetDollars: "20", category: "general",
  });

  async function load() {
    setLoading(true);
    try {
      const result = await api.ads.advertiser();
      setData(result);
      if (accountStatus?.isAdmin) {
        const admin = await api.ads.adminCampaigns().catch(() => ({ campaigns: [] }));
        setAdminCampaigns(admin.campaigns || []);
      }
    } catch (requestError) {
      setError(requestError.message || "Advertiser account could not be loaded.");
    } finally { setLoading(false); }
  }

  useEffect(() => { void load(); }, [accountStatus?.isAdmin]);

  async function submit(event) {
    event.preventDefault();
    setError(""); setNotice(""); setSaving(true);
    try {
      await api.ads.createCampaign({
        businessName: form.businessName,
        contactEmail: form.contactEmail,
        headline: form.headline,
        description: form.description,
        ctaLabel: form.ctaLabel,
        destinationUrl: form.destinationUrl,
        pricingModel: form.pricingModel,
        bidMicros: Math.round(Number(form.bidDollars || 0) * 1_000_000),
        budgetMicros: Math.round(Number(form.budgetDollars || 0) * 1_000_000),
        contextCategories: [form.category],
      });
      setNotice("Campaign submitted for admin review. Online payment is not configured yet, so nothing runs or charges until review and confirmed payment.");
      await load();
    } catch (requestError) {
      setError(requestError.message || "Campaign could not be submitted.");
    } finally { setSaving(false); }
  }

  async function decide(id, decision) {
    setError(""); setNotice("");
    try {
      await api.ads.adminDecision(id, decision);
      setNotice(`Campaign ${decision.replace("_", " ")} recorded.`);
      await load();
    } catch (requestError) {
      setError(requestError.message || "Admin decision failed.");
    }
  }

  const field = (label, key, props = {}) => (
    <div className="space-y-2">
      <Label htmlFor={`ad-${key}`}>{label}</Label>
      <Input id={`ad-${key}`} value={form[key]} onChange={(e) => setForm({ ...form, [key]: e.target.value })} className="h-11" {...props} />
    </div>
  );

  return (
    <PageContainer title="Advertise on Biz" description="One clearly sponsored card below an answer. Ads never influence Biz answers, and advertisers never receive conversations.">
      <div className="w-full">
        {error && <div className="mt-5 rounded-xl bg-destructive/10 p-3 text-sm text-destructive">{error}</div>}
        {notice && <div className="mt-5 rounded-xl bg-primary/10 p-3 text-sm">{notice}</div>}
        {data?.payment && (
          <div className="biz-glass mt-5 rounded-[20px] p-4 text-sm leading-6 text-muted-foreground">
            <span className="font-semibold text-foreground">Payment placeholder, honestly: </span>{data.payment.message}
          </div>
        )}

        <form onSubmit={submit} className="biz-glass mt-5 grid gap-4 rounded-[24px] p-5 sm:grid-cols-2">
          {field("Business name", "businessName", { required: true, maxLength: 120 })}
          {field("Contact email", "contactEmail", { required: true, type: "email" })}
          {field("Headline", "headline", { required: true, maxLength: 90 })}
          {field("Call to action", "ctaLabel", { maxLength: 32 })}
          <div className="space-y-2 sm:col-span-2">
            <Label htmlFor="ad-description">Description</Label>
            <Input id="ad-description" value={form.description} onChange={(e) => setForm({ ...form, description: e.target.value })} className="h-11" required maxLength={180} />
          </div>
          <div className="space-y-2 sm:col-span-2">
            <Label htmlFor="ad-destinationUrl">Destination (https only)</Label>
            <Input id="ad-destinationUrl" value={form.destinationUrl} onChange={(e) => setForm({ ...form, destinationUrl: e.target.value })} className="h-11" required type="url" />
          </div>
          <div className="space-y-2">
            <Label htmlFor="ad-pricing">Pricing</Label>
            <select id="ad-pricing" value={form.pricingModel} onChange={(e) => setForm({ ...form, pricingModel: e.target.value })} className="h-11 w-full rounded-md border border-input bg-background px-3 text-sm">
              <option value="cpc">CPC — pay per click</option>
              <option value="cpm">CPM — pay per 1,000 impressions</option>
            </select>
          </div>
          <div className="space-y-2">
            <Label htmlFor="ad-category">Context category</Label>
            <select id="ad-category" value={form.category} onChange={(e) => setForm({ ...form, category: e.target.value })} className="h-11 w-full rounded-md border border-input bg-background px-3 text-sm">
              {CATEGORIES.map((category) => <option key={category} value={category}>{category.replace("_", " ")}</option>)}
            </select>
          </div>
          {field(form.pricingModel === "cpc" ? "Bid per click ($)" : "Bid per 1,000 impressions ($)", "bidDollars", { type: "number", min: "0", step: "0.01", required: true })}
          {field("Total budget ($)", "budgetDollars", { type: "number", min: "0.01", step: "0.01", required: true })}
          <Button type="submit" disabled={saving} className="h-12 sm:col-span-2">
            {saving ? <><Loader2 className="mr-2 h-4 w-4 animate-spin" />Submitting…</> : "Submit for admin review"}
          </Button>
        </form>

        <section className="mt-8">
          <h2 className="text-lg font-semibold">Your campaigns</h2>
          {loading ? <p className="mt-3 text-sm text-muted-foreground">Loading…</p> : !data?.campaigns?.length ? (
            <p className="mt-3 text-sm text-muted-foreground">No campaigns yet.</p>
          ) : (
            <div className="mt-3 space-y-3">
              {data.campaigns.map((campaign) => (
                <article key={campaign.id} className="biz-glass rounded-[20px] p-4">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <h3 className="font-semibold">{campaign.headline}</h3>
                    <span className="rounded-full bg-primary/10 px-2.5 py-1 text-xs font-medium text-primary">{campaign.status.replaceAll("_", " ")}</span>
                  </div>
                  <p className="mt-1 text-sm text-muted-foreground">{campaign.description}</p>
                  <p className="mt-2 text-xs text-muted-foreground">
                    {campaign.pricing_model.toUpperCase()} · bid {money(campaign.bid_micros)} · budget {money(campaign.budget_micros)} · spent {money(campaign.spent_micros)} · {campaign.impressions} impressions · {campaign.clicks} clicks · payment {campaign.payment_status.replaceAll("_", " ")}
                  </p>
                </article>
              ))}
            </div>
          )}
        </section>

        {accountStatus?.isAdmin && (
          <section className="mt-8">
            <h2 className="text-lg font-semibold">Admin review</h2>
            <div className="mt-3 space-y-3">
              {adminCampaigns.map((campaign) => (
                <article key={campaign.id} className="biz-glass rounded-[20px] p-4">
                  <h3 className="font-semibold">{campaign.business_name}: {campaign.headline}</h3>
                  <p className="mt-1 text-sm text-muted-foreground">{campaign.description}</p>
                  <p className="mt-1 break-all text-xs text-muted-foreground">{campaign.destination_url} · {campaign.status.replaceAll("_", " ")} · payment {campaign.payment_status.replaceAll("_", " ")} · {campaign.impressions} impressions · {campaign.clicks} clicks</p>
                  <div className="mt-3 flex flex-wrap gap-2">
                    <Button size="sm" onClick={() => decide(campaign.id, "approve")}>Approve</Button>
                    <Button size="sm" variant="outline" onClick={() => decide(campaign.id, "mark_paid")}>Mark payment received</Button>
                    <Button size="sm" variant="outline" onClick={() => decide(campaign.id, "pause")}>Pause</Button>
                    <Button size="sm" variant="destructive" onClick={() => decide(campaign.id, "reject")}>Reject</Button>
                  </div>
                </article>
              ))}
            </div>
          </section>
        )}
      </div>
    </PageContainer>
  );
}
