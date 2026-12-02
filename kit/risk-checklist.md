# My pre-trade checklist

Your AI runs this before every trade idea with `pretrade_gate`. Any "no" means the trade is blocked, not just warned about.

**Checked by code** (from your journal, your limits in config.json and the news calendar, so nobody can just say "yes"):
1. Daily loss limit not hit, and trades left today
2. No losing-streak cooldown, and no weekly or monthly stop hit
3. No high-impact US release within 15 minutes
4. Not re-entering a symbol that already stopped you out today
5. A stop is set, and the size fits your risk rule and your account (use `risk_size` or `futures_size`)

**Only you can answer:**
6. Does the setup match an entry rule in my-rules.md, word for word? (yes / no)
7. Is the stop at a level on my chart, not a round number I picked? (yes / no)

Result: GO, REVIEW_REQUIRED (something could not be checked) or NO_GO (something failed).
Change the limits in config.json under "risk". Keep your own list short enough to run in 30 seconds.
