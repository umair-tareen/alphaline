# Prompts for your AI

Copy, paste, and fill in the [brackets]. Each one is used in the intensive.

## Tighten my rules
Here are my trading rules. For each one, tell me if a stranger could check it on a chart without guessing. If not, rewrite it so they could, using only price, moving averages, volume and time. Keep my intent. Don't add new rules. Then give me the whole list back, ready to paste into my-rules.md.
[paste your rules]

## Mark my chart
Read my rules with rules_get. Then mark today's key levels on [SPY] using only what my rules ask for. Use chart_levels for every price; never guess a number. Keep each label to 5 words or fewer.

## Run my scanner
Read my rules with rules_get, then run scan_watchlist. Score every symbol against each of my rules, show pass or fail per rule, and give me a top 5 ranked by how many rules pass. Use only the numbers the scan returns.

## Weekly journal review
Run weekly_digest. Using only those numbers: 1) tell me in plain words where my mistakes were made and what each one cost me in R, with the trades that show it; 2) compare my results when I followed my rules and when I did not (journal_stats); 3) suggest ONE rule or habit change for next week. Don't guess at anything the numbers don't show.

## Import my trades
I put my thinkorswim statement in data/statements as [file name]. Run journal_import to preview it. Show me the trades, every warning, the time zone it read, and what 1R is set to. Ask me what I risk per trade in dollars and wait for my answer. Only add the trades after I say yes.

## Import from Schwab
Run schwab_import with no dates to list my accounts. I will tell you which one and the dates. Preview first and show me the trades and every warning. Ask me what I risk per trade in dollars and wait. Only add the trades after I say yes.

## Find my leaks
Run leak_finder. Using only those numbers: explain my biggest leaks in plain words, say how sure each one is (ignore any marked "could be noise"), and suggest ONE rule I could add to my-rules.md to stop the worst one. Don't predict anything. No journal yet? Use which "quarter" to practice on a fictional one.

## Am I allowed to trade today?
Run risk_today. Tell me what my rules say about today in two sentences: whether I can trade, how much to risk per trade, and why. Facts and my rules only, no predictions.

## Size a futures trade
Size [ES] long at [entry] with a stop at [stop] using futures_size. If it says zero contracts, show me the micro it suggests and what the risk is per contract.

## Check a trade before I take it
Run pretrade_gate on this idea: [symbol, long/short, entry, stop]. Size it first with risk_size (or futures_size) and pass the shares or contracts. Ask me the two questions only I can answer, then give me the result. If it says NO_GO, say BLOCKED and name each failed check.

## Morning brief
Read rules_get, brief_get and news_get. Mark my watchlist charts using my rules, then save a morning brief with brief_save: what matters today, my levels, event times, and what would make me sit out. Facts only, no predictions.
