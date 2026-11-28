# Security policy

## Reporting a vulnerability

Please report security problems **privately**, using GitHub's private
vulnerability reporting: open the repository's **Security** tab and choose
**Report a vulnerability**. Please do not open a public issue or pull request
for a security problem, and do not post credentials, logs or saved pages in
one.

We will acknowledge a report, keep you updated while we look into it, and
credit you in the fix if you want that.

## What counts

This library handles a student's portal credentials and their personal
records, so reports about these are especially welcome:

- anything that could leak credentials, a security code or personal data
  (into logs, error messages, result documents, files or the network);
- anything that writes data to disk when the caller did not ask for it;
- the command line tools reading credentials from anywhere but stdin or a
  prompt;
- dependency or supply-chain problems in this repository or its CI.

## Supported versions

Until 1.0, only the latest release gets fixes.
