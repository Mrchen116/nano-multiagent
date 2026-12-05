# Bug Repro 2024-12

## Steps to Reproduce

| # | Action | Expected | Actual |
|---|--------|----------|--------|
| 1 | Open notebook | Loads in <1s | Hangs ~4s |
| 2 | Insert table | Renders | Misaligns |
| 3 | Save note | Persists | Lost on restart |

```bash
joplin --profile ./test --command "ls"
```

```js
const notes = await joplin.data.get(['notes']);
console.log(notes.items.length);
```

- [ ] Verify Markdown table renders in preview
- [ ] Verify code block has syntax highlight
- [ ] Verify checkbox state persists on save
- [ ] Verify emoji 🐛 in title renders
- [ ] Verify tag panel opens

> Notes: tested on Joplin 3.5.13 AppImage (Linux x86_64).
