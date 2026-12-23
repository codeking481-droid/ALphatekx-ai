import React, { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { Loader2 } from "lucide-react";
import PublicPage, { LegalSection } from "@/components/layout/PublicPage";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { api } from "@/api/client";
import { useAuth } from "@/lib/AuthContext";
import { SPONSOR_BLOCKLIST, SPONSOR_PACKAGES } from "@/lib/sponsor-packages";

const CATEGORIES = ["general", "business", "technology", "education", "beauty", "health_wellness", "finance", "travel", "food", "entertainment", "sports", "home", "shopping"];

function money(micros) {
  return `$${(Number(micros || 0) / 1_000_000).toFixed(2)}`;
}

const STATUS_LABELS = {
  pending_review: "in review",
  approved_waiting_payment: "approved — waiting for confirmed payment",
  active: "running",
  paused: "paused",
  rejected: "not approved",
  ended: "ended",
};

export default function Advertise() {
  const { accountStatus, isAuthenticated, isLoadingAuth } = useAuth();
  const [data, setData] = useState(null);
  const [adminCampaigns, setAdminCampaigns] = useState([]);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [form, setForm] = useState({
    businessName: "", contactEmail: "", headline: "", description: "",
    ctaLabel: "Learn more", destinationUrl: "https://",
    packageId: "founding-test", category: "general", category2: "",
  });
  const selectedPackage = SPONSOR_PACKAGES.find((item) => item.id === form.packageId) || SPONSOR_PACKAGES[0];

  async function load() {
    if (!isAuthenticated) return;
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

  useEffect(() => { void load(); }, [isAuthenticated, accountStatus?.isAdmin]);

  async function submit(event) {
    event.preventDefault();
    setError(""); setNotice(""); setSaving(true);
    try {
      const categories = [form.category, form.category2].filter(Boolean);
      await api.ads.createCampaign({
        businessName: form.businessName,
        contactEmail: form.contactEmail,
        headline: form.headline,
        description: form.description,
        ctaLabel: form.ctaLabel,
        destinationUrl: form.destinationUrl,
        packageId: form.packageId,
        contextCategories: [...new Set(categories)],
      });
      setNotice("Enquiry submitted for manual review. Nothing runs and nothing is charged until the campaign is approved and payment is manually confirmed as received. We will contact you at the email you gave.");
      await load();
    } catch (requestError) {
      setError(requestError.message || "Enquiry could not be submitted.");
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
    <PublicPage
      title="Advertise on Biz"
      description="Biz is free for everyone. Founding sponsors support it with one clearly labelled sponsored card below an answer — ads never influence Biz answers, and sponsors never receive conversations."
    >
      <div className="biz-glass rounded-[20px] p-4 text-sm leading-6 text-muted-foreground">
        <span className="font-semibold text-foreground">Honest first: </span>
        Biz is early and growing. These are flat <strong className="text-foreground">enquiry/test prices</strong>, not a
        rate card. We do not promise any audience size, reach, impressions, clicks, or sales — a test may bring few or
        even zero clicks. What you get is the sponsored card in rotation for the package days, plus an aggregate
        impressions and clicks report.
      </div>

      <section aria-label="Founding sponsor packages" className="mt-8 grid gap-4 sm:grid-cols-3">
        {SPONSOR_PACKAGES.map((pkg) => (
          <article key={pkg.id} className="biz-glass flex flex-col rounded-[20px] p-5">
            <h2 className="font-semibold">{pkg.name}</h2>
            <p className="mt-2 text-3xl font-semibold tracking-tight">
              ${pkg.priceDollars}
              <span className="ml-1.5 text-sm font-normal text-muted-foreground">flat · {pkg.days} days</span>
            </p>
            <p className="mt-2 text-sm leading-6 text-muted-foreground">{pkg.blurb}</p>
            <ul className="mt-3 space-y-1.5 text-sm leading-6 text-muted-foreground">
              {pkg.includes.map((item) => <li key={item}>· {item}</li>)}
            </ul>
            <p className="mt-3 text-xs text-muted-foreground">Enquiry/test price. No reach or clicks promised.</p>
          </article>
        ))}
      </section>

      <LegalSection title="How it works">
        <p>1. Send the enquiry below. 2. We review it manually against the rules. 3. If approved, we contact you to arrange payment — <strong>there is no online checkout</strong>, and a campaign only starts after payment is manually confirmed as received. 4. Your card runs in rotation for the package days; pause any time and unused days stay paused, not lost.</p>
        <p>
          The card is shown only below a completed answer, only to viewers who confirmed they are 18 or older, never
          on sensitive topics, and never to people who turned ads off. Sponsors receive <strong>aggregate counts
          only</strong> — never conversations, names, or personal data. See <Link to="/privacy">Privacy</Link> and{" "}
          <Link to="/terms">Terms</Link>.
        </p>
      </LegalSection>

      <LegalSection title="Sponsor rules — not accepted">
        <ul className="space-y-1.5">
          {SPONSOR_BLOCKLIST.map((item) => <li key={item}>· {item}</li>)}
        </ul>
        <p>
          Headlines must be true and provable, the destination must be a secure https page that matches the ad, and
          we can reject, pause, or remove any campaign that breaks these rules. If we cannot run a paid campaign,
          the unused part is refunded or rescheduled.
        </p>
      </LegalSection>

      <section className="mt-10">
        <h2 className="text-[17px] font-semibold">Send an enquiry</h2>
        {error && <div className="mt-4 rounded-xl bg-destructive/10 p-3 text-sm text-destructive">{error}</div>}
        {notice && <div className="mt-4 rounded-xl bg-primary/10 p-3 text-sm">{notice}</div>}
        {!isLoadingAuth && !isAuthenticated ? (
          <div className="biz-glass mt-4 rounded-[20px] p-5 text-sm leading-6 text-muted-foreground">
            Sign in with Google to send a sponsor enquiry and track aggregate results.{" "}
            <Link to="/login?returnTo=/advertise" className="font-medium text-primary hover:underline">Sign in</Link>
            {" "}or <Link to="/try-biz" className="font-medium text-primary hover:underline">try guest Biz</Link> first.
          </div>
        ) : (
          <form onSubmit={submit} className="biz-glass mt-4 grid gap-4 rounded-[24px] p-5 sm:grid-cols-2">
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
              <Label htmlFor="ad-package">Founding package (flat enquiry/test price)</Label>
              <select id="ad-package" value={form.packageId} onChange={(e) => setForm({ ...form, packageId: e.target.value, category2: "" })} className="h-11 w-full rounded-md border border-input bg-background px-3 text-sm">
                {SPONSOR_PACKAGES.map((pkg) => (
                  <option key={pkg.id} value={pkg.id}>{pkg.name} — ${pkg.priceDollars} flat · {pkg.days} days</option>
                ))}
              </select>
            </div>
            <div className="space-y-2">
              <Label htmlFor="ad-category">Context category</Label>
              <select id="ad-category" value={form.category} onChange={(e) => setForm({ ...form, category: e.target.value })} className="h-11 w-full rounded-md border border-input bg-background px-3 text-sm">
                {CATEGORIES.map((category) => <option key={category} value={category}>{category.replace("_", " ")}</option>)}
              </select>
            </div>
            {selectedPackage.id === "founding-partner" && (
              <div className="space-y-2">
                <Label htmlFor="ad-category2">Second category (Partner)</Label>
                <select id="ad-category2" value={form.category2} onChange={(e) => setForm({ ...form, category2: e.target.value })} className="h-11 w-full rounded-md border border-input bg-background px-3 text-sm">
                  <option value="">None</option>
                  {CATEGORIES.filter((category) => category !== form.category).map((category) => (
                    <option key={category} value={category}>{category.replace("_", " ")}</option>
                  ))}
                </select>
              </div>
            )}
            <p className="text-xs leading-5 text-muted-foreground sm:col-span-2">
              Submitting is an enquiry, not a purchase. Nothing runs or charges until manual approval and manually
              confirmed payment. No audience, reach, or clicks are promised at these test prices.
            </p>
            <Button type="submit" disabled={saving} className="h-12 sm:col-span-2">
              {saving ? <><Loader2 className="mr-2 h-4 w-4 animate-spin" />Submitting…</> : "Submit enquiry for review"}
            </Button>
          </form>
        )}
      </section>

      {isAuthenticated && (
        <section className="mt-10">
          <h2 className="text-[17px] font-semibold">Your campaigns</h2>
          {loading ? <p className="mt-3 text-sm text-muted-foreground">Loading…</p> : !data?.campaigns?.length ? (
            <p className="mt-3 text-sm text-muted-foreground">No campaigns yet.</p>
          ) : (
            <div className="mt-3 space-y-3">
              {data.campaigns.map((campaign) => (
                <article key={campaign.id} className="biz-glass rounded-[20px] p-4">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <h3 className="font-semibold">{campaign.headline}</h3>
                    <span className="rounded-full bg-primary/10 px-2.5 py-1 text-xs font-medium text-primary">
                      {STATUS_LABELS[campaign.status] || campaign.status.replaceAll("_", " ")}
                    </span>
                  </div>
                  <p className="mt-1 text-sm text-muted-foreground">{campaign.description}</p>
                  <p className="mt-2 text-xs text-muted-foreground">
                    {campaign.sponsor_package
                      ? `${SPONSOR_PACKAGES.find((pkg) => pkg.id === campaign.sponsor_package)?.name || campaign.sponsor_package} · ${money(campaign.budget_micros)} flat · ${campaign.duration_days || "—"} days`
                      : `${String(campaign.pricing_model || "flat").toUpperCase()} · budget ${money(campaign.budget_micros)}`}
                    {" "}· {campaign.impressions} impressions · {campaign.clicks} clicks (aggregate only) · payment {String(campaign.payment_status || "pending").replaceAll("_", " ")}
                    {campaign.ends_at ? ` · runs until ${new Date(campaign.ends_at).toLocaleDateString()}` : ""}
                  </p>
                </article>
              ))}
            </div>
          )}
        </section>
      )}

      {accountStatus?.isAdmin && (
        <section className="mt-10">
          <h2 className="text-[17px] font-semibold">Admin review</h2>
          <p className="mt-1 text-sm text-muted-foreground">
            Approve first, then mark payment received only when the money has actually arrived. A flat campaign
            starts its package days when both are done.
          </p>
          <div className="mt-3 space-y-3">
            {adminCampaigns.map((campaign) => (
              <article key={campaign.id} className="biz-glass rounded-[20px] p-4">
                <h3 className="font-semibold">{campaign.business_name}: {campaign.headline}</h3>
                <p className="mt-1 text-sm text-muted-foreground">{campaign.description}</p>
                <p className="mt-1 break-all text-xs text-muted-foreground">
                  {campaign.destination_url} · {campaign.sponsor_package || campaign.pricing_model} · {money(campaign.budget_micros)}
                  {" "}· {STATUS_LABELS[campaign.status] || campaign.status} · payment {String(campaign.payment_status || "pending").replaceAll("_", " ")}
                  {" "}· {campaign.impressions} impressions · {campaign.clicks} clicks · {campaign.contact_email}
                </p>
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
    </PublicPage>
  );
}
