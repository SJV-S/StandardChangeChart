# Labels (folders)

Labels sort charts in the user's chart list. Each label is listed beside the charts and opens like a folder, and a chart can have several. They are stored in the chart's `tags` field.

- The user may say folder, label, tag, group or category: all mean these labels. Do not confuse them with the text on phase, aim and celeration lines.
- Run `list` first and reuse a label that fits; spelling is matched ignoring case. Add labels only when the user asks for them or has told you how to file charts.
- **A label is there to group charts.** One that only a single chart has sorts nothing: never make a label out of a chart's own name or subject. Use a broad one that several charts share (`markets`, not `gold price`).
- **Asked to label or organise many charts:** read the whole `list` first, then plan the full set of labels before writing any. Aim for a handful, about 3 to 7 for 30 charts, each on at least 3 charts, and one label per chart unless a second one groups charts too. Put a chart that fits nowhere under the nearest broad label, or leave it without one and say so. Labels the user already has stay, and are used first.
- Show the user that plan as label names with the number of charts in each, not just as a list of subjects, and wait for their yes unless they told you to go ahead. Then run `label` once per chart, and check with `list` that the counts match the plan.
- "Move it to X" = `label "<name>" --add X --remove <old>`. `create` takes `--labels`.
- The labels are the owner's. The user sees yours when they switch to your account; a chart you shared with them they file themselves. On a chart shared with you for editing you change what its owner sees, and everyone who has the chart can read them: keep sensitive wording out of them.
