# Forge demo

The coffee-shop site the agent edits during the demo, plus the sample request.

```bash
# 1. Copy the site into its own git repo (the agent edits this copy).
cp -r demo/coffee-shop ../coffee-shop-live && git -C ../coffee-shop-live init -q && git -C ../coffee-shop-live add -A && git -C ../coffee-shop-live commit -qm "demo site"

# 2. Serve it without caching so the preview shows every edit.
python3 demo/serve_nostore.py 4321 ../coffee-shop-live

# 3. Start Forge with its own data folder, so the CLI never reaches an installed T3 Code.
node scripts/dev-runner.ts --home-dir ~/.forge dev

# 4. Register the site and send the request. Without --base-dir the CLI talks to ~/.t3/userdata.
node apps/server/src/bin.ts project add ../coffee-shop-live --base-dir ~/.forge
node apps/server/src/bin.ts thread start ../coffee-shop-live "$(cat demo/sample-request.md)" --title "Order Now CTA" --base-dir ~/.forge
```

Open `/client?preview=http://127.0.0.1:4321` in Forge for the client view. Settling the thread in the
developer view marks the request as approved.

Requests from a meeting use the format in `sample-request.md`: a one-line task, a `## Meeting summary`
list, a `## Task` section, and a `<!-- forge:meeting source=voice|typed -->` marker.
