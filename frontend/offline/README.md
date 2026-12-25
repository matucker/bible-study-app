# Offline Bible data

Open **Offline Reading** in the sidebar of the built site on localhost or trusted HTTPS. Choose **Download Bible**. Wait for **Ready for offline reading** before disconnecting. A browser tab is enough. Ordinary HTTP and the Vite development server retain online reading.

**Read** opens the downloaded edition even if it is absent from the server module list. The continuous reader also prefers local chapters for that exact module code. Online passage previews, searches, study resources and account workspaces still use the server. The offline view keeps a separate position and layout on this browser, shared by its users. It cannot verify account identity.

**Update Bible** checks the current release, **Resume or repair** rechecks incomplete downloads, and **Remove** clears active and staged Bible records. Startup files can be disabled separately. Changing site address or browser profile uses a different store. Browser cleanup may require another download.

## Source and updates

- [Berean Standard Bible, BSB Publishing v5.24](https://github.com/BSB-publishing/bsb2usfm/releases/tag/v5.24), unmodified standard BSB_usj.zip, without interlinear or Strong’s datasets. [Publisher public-domain declaration](https://berean.bible/licensing.htm) and [format and licensing notes](https://github.com/BSB-publishing/bsb2usfm).
- The Vite build checks the pinned SHA-256 and emits public static JSON in dist/bibles/BSB. Neither the ZIP nor book packets enter the startup cache. There is no remote download at build time, server extraction, migration or new service.
- To update, review the publisher release and rights, replace the archive, update its hash and attribution in buildBibles.js, then run npm test and npm run build in frontend. Check counts, representative headings, notes and numbering before release. A changed packet gets a new digest. Unchanged packets are reusable.
- Only add public editions with verified rights to redistribute the complete source and rendered content for indefinite local use. Keep restricted editions such as NASB1995 excluded pending explicit approval. Never add private modules to this directory.
- Verify a release with a fresh browser profile, interrupt and resume a download, quit the browser completely, disconnect, reopen /cell and navigate across books. Reconnect, update, remove and confirm online reading still works.
