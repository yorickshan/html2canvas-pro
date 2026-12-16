#!/bin/sh
# Exercise the release script in a disposable local repository with no remote.
set -eu
root=$(pwd)
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
cp package.json "$work/"
ln -s "$root/scripts" "$work/scripts"
cd "$work"
git init -q -b main
git config user.name 'Release test'
git config user.email 'release-test@example.invalid'
git config commit.gpgsign false
git config tag.gpgsign false
git config core.hooksPath /dev/null
node -e "const p=require('./package.json'); p.version='1.2.3'; require('fs').writeFileSync('package.json',JSON.stringify(p,null,2)+'\\n')"
touch CHANGELOG.md
git add package.json CHANGELOG.md
git commit -qm 'feat: sample change'

check_bump() {
    sh scripts/version-upgrade.sh "$1"
    test "$(node -p "require('./package.json').version")" = "$2"
    test "$(git tag --points-at HEAD)" = "v$2"
    test "$(git log -1 --format=%s)" = "chore(release): v$2"
}

check_bump patch 1.2.4
grep -qF '1.2.4' CHANGELOG.md
check_bump patch 1.2.5
check_bump preminor 1.3.0-0
check_bump prerelease 1.3.0-1
check_bump 1.4.0-rc.2 1.4.0-rc.2

before=$(git rev-parse HEAD)
git tag v1.4.0
for input in patch unknown '--help' 'patch
major'; do
    if sh scripts/version-upgrade.sh "$input"; then
        echo "Unexpected success for $input" >&2
        exit 1
    fi
done
test "$before" = "$(git rev-parse HEAD)"
git diff --exit-code HEAD
