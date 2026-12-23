import React from "react";
import { Link } from "react-router-dom";
import PublicPage, { LegalSection } from "@/components/layout/PublicPage";

// Optional public contact email, set by the owner at build time. When
// unset, the pages point at the signed-in enquiry form instead of
// inventing an address.
const CONTACT_EMAIL = import.meta.env.VITE_BIZ_CONTACT_EMAIL || "";

export function ContactRoute() {
  if (CONTACT_EMAIL) {
    return <>email <a href={`mailto:${CONTACT_EMAIL}`}>{CONTACT_EMAIL}</a></>;
  }
  return (
    <>
      sign in and use the enquiry form on <Link to="/advertise">Advertise on Biz</Link>,
      or message Biz from the account you signed up with
    </>
  );
}

const UPDATED = "23 December 2026";

export function Privacy() {
  return (
    <PublicPage
      title="Privacy"
      description={`How Biz handles your data. Last updated ${UPDATED}. Biz is free for everyone; sponsored cards help support it.`}
    >
      <LegalSection title="The short version">
        <p>
          <strong>Advertisers never receive your conversations.</strong> A sponsored card is chosen from one coarse
          category (for example “education”) worked out on your device, and sponsors only ever see aggregate
          impression and click counts. You can <strong>turn ads off free</strong> at any time in Settings — there is
          no paid tier and no premium gate.
        </p>
      </LegalSection>
      <LegalSection title="Account and sign-in">
        <p>
          Full accounts sign in with Google. We store your name, email address, and whether Google verified that
          email, plus account settings such as your 18+ confirmation for sponsored cards and your ads opt-out
          choice. Guest Biz is separate: it does not read account data, and guest activity is temporary.
        </p>
      </LegalSection>
      <LegalSection title="Conversations, files, and memory">
        <p>
          To answer you, Biz processes your messages and any files you attach, and sends the parts needed to the AI
          providers that generate replies. Conversations, projects, and things you ask Biz to remember are stored
          against your account so Biz can continue your work. Connected apps (for example Gmail, Calendar, or
          LinkedIn) are only accessed after you connect them, and consequential actions such as sending or posting
          still need your approval.
        </p>
      </LegalSection>
      <LegalSection title="Sponsored cards and ads data">
        <p>
          At most <strong>one clearly labelled sponsored card</strong> can appear, below a completed answer. It is
          fetched after the answer exists, so it can never change what Biz said. Only a coarse context category and
          a sensitive-topic flag leave your browser for ad serving — never the conversation text. Ads are suppressed
          on sensitive topics, shown only after you confirm you are 18 or older, and never shown if you have turned
          ads off. For counting, we store a hashed viewer identifier, the category, and whether the card was
          clicked; sponsors receive <strong>aggregate counts only</strong>.
        </p>
        <p>
          Turning ads off in Settings saves the choice on your device and on your account, so it follows you.
          Turning them back on is also free.
        </p>
      </LegalSection>
      <LegalSection title="Cookies and local storage">
        <p>
          Biz uses a session cookie to keep you signed in, and local storage on your device for preferences such as
          theme, guest session, age confirmation, and your ads choice. We do not sell personal data.
        </p>
      </LegalSection>
      <LegalSection title="Children">
        <p>Biz accounts and sponsored cards are for people aged 18 or older.</p>
      </LegalSection>
      <LegalSection title="Your choices and contact">
        <p>
          You can disconnect connected apps, delete conversations and memories in the app, and turn ads off in
          Settings. For anything else — access, correction, or deletion of your data — <ContactRoute />.
          We may update this page as Biz grows; the date above will change when we do.
        </p>
      </LegalSection>
    </PublicPage>
  );
}

export function Terms() {
  return (
    <PublicPage
      title="Terms"
      description={`The rules for using Biz. Last updated ${UPDATED}.`}
    >
      <LegalSection title="Biz is free">
        <p>
          <strong>Biz is free for everyone right now.</strong> There is no premium plan, no paid “no ads” tier, and
          no feature locked behind payment. One clearly labelled sponsored card below an answer helps support the
          service, and you can turn ads off free in Settings. If that ever changes, we will say so here first.
        </p>
      </LegalSection>
      <LegalSection title="Using Biz">
        <p>
          You must be 18 or older. Sign in with your own Google account, keep it secure, and do not use Biz to break
          the law, harm others, spam, impersonate people, or attack the service. Biz can browse, draft, and prepare
          actions, but sending, posting, buying, or deleting on your behalf needs your approval first.
        </p>
      </LegalSection>
      <LegalSection title="AI answers">
        <p>
          Biz is an AI assistant. Answers can be wrong or out of date, especially on medical, legal, financial, and
          exam matters — check important things before acting on them. Sponsored cards are advertising, are always
          labelled “Sponsored”, and never change Biz answers.
        </p>
      </LegalSection>
      <LegalSection title="Sponsors">
        <p>
          Founding sponsor packages on <Link to="/advertise">Advertise on Biz</Link> are flat enquiry/test prices.
          No audience size, reach, impressions, clicks, or sales are promised. Every campaign is reviewed manually,
          blocked categories are refused, and nothing runs until approval and manually confirmed payment. Sponsors
          receive aggregate counts only, never conversations or personal data. We can pause or remove a campaign
          that breaks the sponsor rules; if we cannot run a paid campaign, the unused part is refunded or rescheduled.
        </p>
      </LegalSection>
      <LegalSection title="Availability and changes">
        <p>
          Biz is provided as-is while it grows; features may change or be unavailable at times, and guest use is
          rate-limited. We may suspend accounts that abuse the service. These terms may be updated — the date above
          shows the current version.
        </p>
      </LegalSection>
      <LegalSection title="Contact">
        <p>Questions about these terms: <ContactRoute />. See also <Link to="/privacy">Privacy</Link> and <Link to="/about">About &amp; Contact</Link>.</p>
      </LegalSection>
    </PublicPage>
  );
}

export function About() {
  return (
    <PublicPage
      title="About Biz"
      description="Biz is an AI assistant by Alphatekx — free for everyone, supported by one clearly labelled sponsored card below an answer."
    >
      <LegalSection title="What Biz does">
        <p>
          Biz chats, teaches, browses the public web, drafts, builds, and runs multi-step jobs for you — with your
          approval before anything is sent, posted, or bought. Try it without an account in{" "}
          <Link to="/try-biz">guest Biz</Link>, or <Link to="/login">sign in with Google</Link> for the full account.
        </p>
      </LegalSection>
      <LegalSection title="Free, supported by sponsors">
        <p>
          There is no premium plan and no paid “no ads” tier. At most one sponsored card appears below a completed
          answer, only for confirmed 18+ viewers, never on sensitive topics, and never influencing the answer.
          Turning ads off is free in Settings and is remembered on your device and account. Businesses can support
          Biz as founding sponsors on <Link to="/advertise">Advertise on Biz</Link>.
        </p>
      </LegalSection>
      <LegalSection title="House projects">
        <p>
          Some sponsored cards are our own projects, labelled sponsored like every other card:{" "}
          <a href="https://alphastudy.is-pro.dev" target="_blank" rel="noreferrer">Alpha Study</a> for WAEC and JAMB
          practice, <a href="https://play.google.com/store/apps/details?id=com.skinsnap.app" target="_blank" rel="noreferrer">SkinSnap</a>{" "}
          for tracking a skin routine, and Alphatekx websites for growing businesses.
        </p>
      </LegalSection>
      <section id="contact" className="mt-8 scroll-mt-24">
        <h2 className="text-[17px] font-semibold tracking-[-0.01em]">Contact</h2>
        <div className="mt-2 space-y-2.5 text-[14.5px] leading-relaxed text-muted-foreground [&_a]:font-medium [&_a]:text-primary [&_a:hover]:underline">
          <p>
            For support, privacy requests, a website from Alphatekx, or anything else: <ContactRoute />.
          </p>
          <p>
            To sponsor Biz, start on <Link to="/advertise">Advertise on Biz</Link> — packages, rules, and the
            enquiry form are all there. Payment is confirmed manually; there is no online checkout yet.
          </p>
        </div>
      </section>
    </PublicPage>
  );
}
