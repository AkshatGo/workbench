# Workbench privacy notice

Version 2026-12-16. Draft for legal review before launch; text in [brackets] is filled in by the operator.

Workbench runs on your computer. Your code, your diffs, your prompts and what the model writes stay on your computer, or go straight from your computer to the services you connect (your Anthropic key, GitHub, Neon, Vercel, Render). **Workbench's server never receives them.** This notice covers the little that does reach Workbench, and only if you choose a feature that needs it.

## Who is responsible

[Operator name], [address], is the Data Fiduciary under India's Digital Personal Data Protection Act, 2023 (DPDP Act). Contact for privacy questions and grievances: [privacy email]. [Grievance officer name, if appointed.]

## What we collect, why, and for how long

| When | What | Why | Kept |
| --- | --- | --- | --- |
| You sign in (optional) | Your GitHub account id, login and primary verified email | To give you an account, a licence and receipts | Until you delete your account |
| You use a device | Which kind of device you signed in from, and when it was last used | So you can see and end your sessions | Until the session ends or after 180 days |
| You buy Pro | Your subscription's id and status from Razorpay or Stripe | To know you have Pro | Until you delete your account |
| You use Pro credits | For each model call: the model, token counts and cost. **Not** the prompt or the answer | To bill credits and show your usage | Until you delete your account |
| You sync Recap (Pro) | The names of concepts you have answered and how often you got them right | To show the same Recap progress on your other computers | Until you delete your account or turn sync off |
| You turn on crash reports | The error, where it happened in Workbench, the version and operating system. Secrets, names, paths and URLs are removed on your computer first, and you can read each report before it is sent | To fix crashes | 90 days, not linked to your account |
| Any request to the server | Technical logs (time, address, path, status). No request bodies | Security and abuse prevention | [One year, or as required by the DPDP Rules] |

We do not sell personal data, show ads, or use your data to train models.

## Who else processes it

- **GitHub** handles sign-in.
- **Razorpay** (India: UPI Autopay, cards) or **Stripe** (elsewhere) take payments on their own pages. We never see card or UPI details.
- **Anthropic** runs the model when you use Pro credits. Your prompts pass through our server to Anthropic without being stored by us; Anthropic's own terms and retention apply.
- **[Hosting provider]** and **[database provider]** run the server and its database in [region].

Your data may be processed outside India where these providers operate, as the DPDP Act allows unless the Government restricts a country.

## Your consent and your rights

You consent by signing in, after reading this notice. You can withdraw consent at any time by deleting your account; it is as easy as giving it.

In Workbench, **Settings → Account**:

- **Download my data**: everything the server holds about you, as a file.
- **Delete my account**: erases it from the server and cancels any payment. Signed licences on your computers stop working within 14 days.

You can also write to [privacy email] to access, correct, update or erase your data, to nominate someone to act for you, or to raise a grievance. We answer within 90 days. If you are not satisfied, you can complain to the Data Protection Board of India.

## Children

Workbench is for people aged 18 and over. If you are under 18, a parent or guardian must contact [privacy email] to give verifiable consent before you sign in.

## Security and breaches

Session tokens are stored only as hashes. Payment webhooks are signature-checked. Your Anthropic key and provider tokens stay in your computer's keychain. If a breach affects your data, we will tell you without delay, in plain language, with what happened, the likely impact, what we are doing and how to reach us, and report it to the Data Protection Board as the DPDP Rules require.

## Changes

If this notice changes, Workbench shows the new version and asks you to accept it before you sign in again. Earlier versions are kept in the project's history.
