#!/bin/sh
# Test real pushes against a disposable bare repository. Never contact GitHub.
set -eu
root=$(pwd)
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
export GIT_ALLOW_PROTOCOL=file
git init -q --bare -b main "$work/origin.git"
git init -q -b main "$work/checkout"
cp package.json "$work/checkout/"
ln -s "$root/scripts" "$work/checkout/scripts"
cd "$work/checkout"
git remote add origin "$work/origin.git"
git config user.name 'Release test'
git config user.email 'release-test@example.invalid'
git config commit.gpgsign false
git config tag.gpgsign false
git config core.hooksPath /dev/null
git config push.followTags true
node -e "const p=require('./package.json'); p.version='1.2.3'; require('fs').writeFileSync('package.json',JSON.stringify(p,null,2)+'\\n')"
touch CHANGELOG.md
git add package.json CHANGELOG.md
git commit -qm 'feat: sample change'
git tag -a local-only -m 'Unrelated annotated tag'
git tag list

remote_git() {
    git --git-dir="$work/origin.git" "$@"
}

expect_failure() {
    if sh scripts/version-upgrade.sh "$1"; then
        echo "Unexpected release success for $1" >&2
        exit 1
    fi
}

check_bump() {
    sh scripts/version-upgrade.sh "$1"
    test "$(node -p "require('./package.json').version")" = "$2"
    test "$(git tag --points-at HEAD)" = "v$2"
    test "$(git log -1 --format=%s)" = "chore(release): v$2"
    test "$(remote_git rev-parse refs/heads/main)" = "$(git rev-parse HEAD)"
    test "$(remote_git rev-parse "refs/tags/v$2")" = "$(git rev-parse "refs/tags/v$2")"
    test "$(remote_git cat-file -t "refs/tags/v$2")" = tag
    test -z "$(remote_git tag --list local-only list)"
}

check_bump patch 1.2.4
grep -qF '1.2.4' CHANGELOG.md
check_bump patch 1.2.5
check_bump preminor 1.3.0-0
check_bump prerelease 1.3.0-1
check_bump 1.4.0-rc.2 1.4.0-rc.2

before=$(git rev-parse HEAD)
git checkout -qb topic
expect_failure minor
test "$(git rev-parse HEAD)" = "$before"
git diff --exit-code HEAD
git checkout -q main

git tag v1.4.0
for input in patch unknown '--help' 'patch
major'; do
    expect_failure "$input"
done
test "$before" = "$(git rev-parse HEAD)"
git diff --exit-code HEAD

# A remote tag conflict must leave both remote refs unchanged.
remote_git update-ref refs/tags/v1.5.0 "$before"
expect_failure 1.5.0
test "$(git rev-parse 'v1.5.0^{commit}')" = "$(git rev-parse HEAD)"
test "$(git rev-parse HEAD)" != "$before"
test "$(remote_git rev-parse refs/heads/main)" = "$before"
test "$(remote_git rev-parse refs/tags/v1.5.0)" = "$before"

# If main advances independently, a rejected push must not publish the tag.
git checkout -qb concurrent "$before"
git commit --allow-empty -qm 'feat: concurrent change'
git push --quiet --no-follow-tags origin HEAD:refs/heads/main
git checkout -q main
expect_failure patch
test "$(git rev-parse 'v1.5.1^{commit}')" = "$(git rev-parse HEAD)"
test "$(remote_git rev-parse refs/heads/main)" = "$(git rev-parse concurrent)"
test -z "$(remote_git tag --list v1.5.1)"
