# V0.1 Windows historical launcher rollback

A = `951c67041547051109283b2d8c8e197ec0cae1d3`; B =
`22b35a9fd2d753bcd7c5c18f574b57a16834a654`. The prior rehearsal
tested data services directly; this lane additionally builds both real snapshots
and starts the installed launcher and its proxied Host from each prepared slot.

1. Only a temporary bare clone supplies the local release ref. Prepare and
   launch A, opening a synthetic Markdown file and creating a native AI session.
2. Advance the local ref to B. Confirm pointer and checkout SHA, update and
   launch B. Open the same file, edit and save through the Host. Compare bytes
   on disk. Create a second native AI session.
3. Roll back the installed slot to A without changing the remote ref; verify
   the B-written text via the normal open API, disk bytes and both session IDs
   and readable session records. Switch the already prepared pointer back to B
   and verify the same evidence.
4. Check normal Host shutdown and the two locks after every launch. Preserve the
   original TAP and require the completion marker.

This lane uses a shared disposable external Store and a synthetic project. It
does not contact a model provider, store credentials, launch an interactive
desktop browser, exercise a data schema migration, or publish/update any
remote ref. Empty session creation and reopen are tested; conversation message
round trips are not. It does not replace personal Windows acceptance or
interactive AUTH approval.
