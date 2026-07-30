#!/usr/bin/env bash

set -euo pipefail

fail() {
  printf "release: %s\n" "$1" >&2
  exit 1
}

branch=$(git branch --show-current)
[[ "$branch" == "main" ]] || fail "run this command from main, not $branch"

[[ -z "$(git status --porcelain)" ]] || fail "working tree must be clean"

git fetch origin main --tags

local_sha=$(git rev-parse HEAD)
remote_sha=$(git rev-parse origin/main)
[[ "$local_sha" == "$remote_sha" ]] || fail "local main must match origin/main"

version=$(bun -p "require('./package.json').version")
manifest_version=$(bun -p "require('./public/manifest.json').version")
[[ "$version" == "$manifest_version" ]] || fail "package version $version does not match manifest version $manifest_version"

tag="v$version"
if git rev-parse --quiet --verify "refs/tags/$tag" >/dev/null; then
  fail "tag $tag already exists locally"
fi

if git ls-remote --exit-code --tags origin "refs/tags/$tag" >/dev/null 2>&1; then
  fail "tag $tag already exists on origin"
else
  remote_tag_status=$?
  [[ "$remote_tag_status" -eq 2 ]] || fail "could not verify whether tag $tag exists on origin"
fi

make package
git tag --annotate "$tag" --message "Release $tag"
git push origin "$tag"

printf "release: pushed %s; GitHub Actions will publish the release\n" "$tag"
