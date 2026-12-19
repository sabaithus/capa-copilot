# CAPA Copilot privacy policy

Last updated: 2026-12-19

CAPA Copilot is a Forge app for Jira and Confluence. It runs entirely on Atlassian's platform ("Runs on Atlassian"). It has no servers of its own, makes no calls to external services and uses no third-party AI provider.

## What the app processes

- **Jira and Confluence content** on the site where it is installed: nonconformance issues, process change records, SOP pages and the CAPA reports it creates. It reads and writes this content through Atlassian's APIs, with the permissions of the person using it or of the app.
- **Atlassian account IDs and display names** of people who draft, review, sign, launch or verify a CAPA. These are written to the CAPA record and its audit trail, because a CAPA must show who approved what and when.
- **Signing PINs**, stored only as a salted PBKDF2 hash. The PIN itself is never stored.
- **Rovo agent conversations**, which are handled by Atlassian Rovo. The app only receives the tool calls the agent makes.

## Where the data is stored

In the customer's own Jira and Confluence site and in Forge storage for that installation, hosted by Atlassian. Nothing is copied outside Atlassian's platform.

## Sharing

The app developer does not receive, sell or share customer data. No analytics or tracking is used.

## Retention and deletion

CAPA records and audit trails stay in Forge storage while the app is installed. Demo data can be removed from the setup page. Uninstalling the app removes its Forge storage according to Atlassian's data retention rules. Jira issues and Confluence pages created by the app belong to the customer and stay on the site.

## Contact

Questions or requests: open an issue at https://github.com/sabaithus/capa-copilot/issues
