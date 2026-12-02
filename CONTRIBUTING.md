# Contributing

Thanks for helping. This library reads a student's own records from the MSRIT
parents portal, so most changes are either a parser that follows the portal's
markup or a fix to how a session behaves.

## Setup

You need Node.js 22 or newer and Google Chrome. The tests drive the installed
Chrome through Playwright's `chrome` channel; none of them contacts the real
portal.

```bash
npm ci
npm test
```

Some tests cover the optional Python reader and are skipped unless
`SCRAPLING_PYTHON` points at a Python that has the extra installed:

```bash
python3 -m venv .venv
.venv/bin/pip install -r requirements-scrapling.txt
SCRAPLING_PYTHON=.venv/bin/python npm test
```

## Ground rules

- **Never commit real student data.** Fixtures in `test/fixtures/` are
  written by hand from a page's *shape*, with made-up names, USNs, marks and
  dates (the placeholder USN is `1MS00XX000`). Do not paste a saved page, a
  screenshot, a log or a real value into a test, an issue or a pull request.
- **Credentials only come in through the API.** The library reads no
  environment variables, loads no `.env`, and writes credentials nowhere.
  The command line reads them from stdin or a prompt, never from arguments.
- **The library writes no files** unless the caller passes an option that
  asks for it (`diagnosticsDir`, `--photo-file`).
- **Comments explain behaviour**, not history: say what the code does and why
  the portal needs it, not who found it when.
- Run `npm test` before you open a pull request, and add a test for what you
  change. Output shapes are checked against `schema/`; if a change alters a
  result, update the schema and `test/schemas.test.js` together.

## Updating a parser after the portal changes

`tools/capture_portal_page.js` records a page's HTML, a screenshot and its
controls while you are logged in. **Its output contains your own real data.**
It is written outside the repository by default; keep it there, never commit
it, and build the fixture by hand from the page's shape.

## Sign your commits (DCO)

This project uses the [Developer Certificate of Origin](https://developercertificate.org/).
Add a `Signed-off-by` line to every commit with `git commit -s`:

```
Signed-off-by: Your Name <you@example.com>
```

By signing off you certify the following (Developer Certificate of Origin 1.1):

> (a) The contribution was created in whole or in part by me and I have the
> right to submit it under the open source license indicated in the file; or
>
> (b) The contribution is based upon previous work that, to the best of my
> knowledge, is covered under an appropriate open source license and I have
> the right under that license to submit that work with modifications,
> whether created in whole or in part by me, under the same open source
> license (unless I am permitted to submit under a different license), as
> indicated in the file; or
>
> (c) The contribution was provided directly to me by some other person who
> certified (a), (b) or (c) and I have not modified it.
>
> (d) I understand and agree that this project and the contribution are
> public and that a record of the contribution (including all personal
> information I submit with it, including my sign-off) is maintained
> indefinitely and may be redistributed consistent with this project or the
> open source license(s) involved.

## Licence of contributions

This project is licensed under the [PolyForm Strict License 1.0.0](LICENSE).
By submitting a contribution you agree that:

- it is accepted under that same licence, and
- the maintainers may relicense your contribution, for example under a
  different licence in a later version of the project.

Only submit work you have the right to submit on these terms.

## Reporting problems

Bugs and feature requests go in GitHub issues. Security problems do not: see
[SECURITY.md](SECURITY.md).
