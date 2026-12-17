#!/bin/sh
set -eu

if [ "$#" -ne 1 ] || ! node -e '
  const valid = /^(major|minor|patch|premajor|preminor|prepatch|prerelease|v?[0-9]+\.[0-9]+\.[0-9]+([-+][0-9A-Za-z.+-]+)?)$/;
  process.exit(valid.test(process.argv[1]) ? 0 : 1);
' -- "$1"; then
  echo 'Usage: pnpm release <major|minor|patch|premajor|preminor|prepatch|prerelease|version>' >&2
  exit 1
fi

if [ "$(git symbolic-ref --quiet HEAD)" != refs/heads/main ]; then
  echo 'Switch to main before creating a release.' >&2
  exit 1
fi
git remote get-url --push origin >/dev/null

if ! git diff --quiet || ! git diff --cached --quiet; then
  echo 'Commit or stash tracked changes before creating a release.' >&2
  exit 1
fi

# Resolve the requested bump before touching the checkout. npm also validates
# explicit versions and handles prerelease increments.
scratch=$(mktemp -d)
trap 'rm -rf "$scratch"' EXIT
cp package.json "$scratch/"
(
  cd "$scratch"
  npm version --no-git-tag-version --ignore-scripts "$1"
)
version=$(node -p "require(process.argv[1]).version" "$scratch/package.json")
tag="v$version"
if git show-ref --verify --quiet "refs/tags/$tag"; then
  echo "Tag $tag already exists." >&2
  exit 1
fi

cp "$scratch/package.json" package.json
node scripts/generate-changelog.mjs CHANGELOG.md 1
git add package.json CHANGELOG.md
git commit -m "chore(release): $tag"
git tag -a "$tag" -m "$tag"

# Keep main and its release tag together, even when push.followTags is enabled.
if ! git push --atomic --no-follow-tags origin HEAD:refs/heads/main "refs/tags/$tag:refs/tags/$tag"; then
  echo "Push failed. The release commit and $tag are still local. Check origin before retrying the push." >&2
  exit 1
fi
