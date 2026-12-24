# Releasing

`node build.js` writes two packages to `dist/`. `keepline-<version>.vsix` is the full version for GitHub. `keepline-store-<version>.vsix` is the version for the stores.

## Each release

1. Change `version` in `package.json` and add a `## <version>` section to `CHANGELOG.md`. That section becomes the release notes.
2. Commit, then push a tag with the same number, for example `v1.0.0`.

`release.yml` runs the tests, builds both packages and creates the GitHub release. Installed copies of the full version offer it within about 13 hours. They look for a tag like `v1.2.3` and a file named `keepline.vsix`, so keep both names. The text in `docs/release-files.md` is added to the notes of every release.

Every push to `main` and every pull request is tested and built too. The packages are attached to the workflow run.

## Turn on the stores

VS Code Marketplace:

1. Create the publisher `racha` at https://marketplace.visualstudio.com/manage. The ID can't be changed later.
2. On that page, add a Trusted Publishing policy for the repository `racha/keepline` and the workflow `release.yml`.

Open VSX:

1. Create an account at https://accounts.eclipse.org/user/register with the GitHub username `racha`.
2. Log in to https://open-vsx.org with GitHub, choose "Log in with Eclipse" on the profile page, and agree to the Publisher Agreement.
3. Create a token at https://open-vsx.org/user-settings/tokens and save it in the GitHub repository as the Actions secret `OVSX_PAT`.
4. Create the namespace: `npx ovsx create-namespace racha -p <token>`.

Then set the repository variable `PUBLISH_TO_STORES` to `true`. From the next tag on, `release.yml` also publishes to both stores, and skips a version that is already there. Change the install steps in `README.md` at the same time.
