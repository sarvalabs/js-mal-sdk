[coco]
version = "0.9.3"

[module]
name = "AuthorityRegistry"
version = "2.0.0"
license = ["MIT", "Apache-2.0"]
repository = "https://github.com/sarvalabs/js-mal-sdk"
authors = ["Gokul <gokulramalingam1@gmail.com>"]

[target]
os = "MOI"
arch = "PISA"

[target.moi]
format = "YAML"
output = "authority_registry"

[target.pisa]
format = "ASM"
version = "0.8.2"

[lab.render]
big_int_as_hex = false
bytes_as_hex = false

[lab.config.default]
url = "http://127.0.0.1:6060"
env = "main"

# Alice grants to bob, bob delegates to carol, and each tries to revoke what
# the other issued. Verified by `coco nut run test`.
[lab.scripts]
registry = [
    "compile AuthorityRegistry from manifest(authority_registry.yaml)",
    "register alice as 0x1111111111111111111111111111111111111111111111111111111111111111",
    "register bob as 0x2222222222222222222222222222222222222222222222222222222222222222",
    "register carol as 0x3333333333333333333333333333333333333333333333333333333333333333",
    "register dave as 0x4444444444444444444444444444444444444444444444444444444444444444",

    "invoke AuthorityRegistry.CreateGrant(context: \"orchard.example/shopping\", grantees: []Identifier{0x2222222222222222222222222222222222222222222222222222222222222222}, scope: []ScopeEntry{{resource: \"orchard:order\", actions: []String{\"buy\"}, constraints: []Constraint{{key: \"max_total\", kind: 2, numbers: []U64{1500}}}}}, max_delegation_depth: 1, expires_at: 99999999999) as alice",
    "invoke AuthorityRegistry.CreateDelegation(grant_id: \"grt_1111111111111111111111111111111111111111111111111111111111111111_1\", parent_id: \"\", depth: 1, delegatee: carol, scope: []ScopeEntry{{resource: \"orchard:order\", actions: []String{\"buy\"}, constraints: []Constraint{{key: \"max_total\", kind: 2, numbers: []U64{300}}}}}, can_delegate: false, expires_at: 99999999999) as bob",
    "invoke AuthorityRegistry.GetGrant(grant_id: \"grt_1111111111111111111111111111111111111111111111111111111111111111_1\") as carol",
    "invoke AuthorityRegistry.GetDelegation(delegation_id: \"del_2222222222222222222222222222222222222222222222222222222222222222_1\") as carol",

    "invoke AuthorityRegistry.RevokeGrant(grant_id: \"grt_1111111111111111111111111111111111111111111111111111111111111111_1\") as bob",
    "invoke AuthorityRegistry.RevokeDelegation(delegation_id: \"del_2222222222222222222222222222222222222222222222222222222222222222_1\") as alice",
    "invoke AuthorityRegistry.RevokeDelegation(delegation_id: \"del_2222222222222222222222222222222222222222222222222222222222222222_1\") as bob",
    "invoke AuthorityRegistry.RevokeGrant(grant_id: \"grt_1111111111111111111111111111111111111111111111111111111111111111_1\") as alice",
    "invoke AuthorityRegistry.GetGrant(grant_id: \"grt_1111111111111111111111111111111111111111111111111111111111111111_1\") as carol",

    "invoke AuthorityRegistry.GetGrant(grant_id: \"grt_3333333333333333333333333333333333333333333333333333333333333333_1\") as alice",
    "invoke AuthorityRegistry.GetDelegation(delegation_id: \"del_3333333333333333333333333333333333333333333333333333333333333333_1\") as alice",
    "get events on bob",

    # Shape checks, as an account with no records.
    "invoke AuthorityRegistry.CreateGrant(context: \"\", grantees: []Identifier{0x2222222222222222222222222222222222222222222222222222222222222222}, scope: []ScopeEntry{{resource: \"r\", actions: []String{\"a\"}}}, max_delegation_depth: 1, expires_at: 99999999999) as dave",
    "invoke AuthorityRegistry.CreateGrant(context: \"c\", grantees: []Identifier{}, scope: []ScopeEntry{{resource: \"r\", actions: []String{\"a\"}}}, max_delegation_depth: 1, expires_at: 99999999999) as dave",
    "invoke AuthorityRegistry.CreateGrant(context: \"c\", grantees: []Identifier{0x2222222222222222222222222222222222222222222222222222222222222222}, scope: []ScopeEntry{}, max_delegation_depth: 1, expires_at: 99999999999) as dave",
    "invoke AuthorityRegistry.CreateGrant(context: \"c\", grantees: []Identifier{0x2222222222222222222222222222222222222222222222222222222222222222}, scope: []ScopeEntry{{resource: \"r\"}}, max_delegation_depth: 1, expires_at: 99999999999) as dave",
    "invoke AuthorityRegistry.CreateGrant(context: \"c\", grantees: []Identifier{0x2222222222222222222222222222222222222222222222222222222222222222}, scope: []ScopeEntry{{resource: \"r\", actions: []String{\"a\"}}}, max_delegation_depth: 17, expires_at: 99999999999) as dave",
    "invoke AuthorityRegistry.CreateDelegation(grant_id: \"g\", parent_id: \"\", depth: 1, delegatee: carol, scope: []ScopeEntry{{resource: \"r\", actions: []String{\"a\"}}}, can_delegate: false, expires_at: 99999999999) as dave",
    "invoke AuthorityRegistry.CreateDelegation(grant_id: \"grt_1111111111111111111111111111111111111111111111111111111111111111_1\", parent_id: \"\", depth: 2, delegatee: carol, scope: []ScopeEntry{{resource: \"r\", actions: []String{\"a\"}}}, can_delegate: false, expires_at: 99999999999) as dave",
    "invoke AuthorityRegistry.CreateDelegation(grant_id: \"grt_1111111111111111111111111111111111111111111111111111111111111111_1\", parent_id: \"del_2222222222222222222222222222222222222222222222222222222222222222_1\", depth: 17, delegatee: carol, scope: []ScopeEntry{{resource: \"r\", actions: []String{\"a\"}}}, can_delegate: false, expires_at: 99999999999) as dave",
    "invoke AuthorityRegistry.CreateDelegation(grant_id: \"grt_1111111111111111111111111111111111111111111111111111111111111111_1\", parent_id: \"del_2222222222222222222222222222222222222222222222222222222222222222_1\", depth: 2, delegatee: carol, scope: []ScopeEntry{{resource: \"r\", actions: []String{\"a\"}}}, can_delegate: false, expires_at: 99999999999) as dave",
    "invoke AuthorityRegistry.RevokeGrant(grant_id: \"grt_4444444444444444444444444444444444444444444444444444444444444444_9\") as dave",
    "invoke AuthorityRegistry.RevokeGrant(grant_id: \"del_4444444444444444444444444444444444444444444444444444444444444444_1\") as dave",
    "invoke AuthorityRegistry.RevokeDelegation(delegation_id: \"del_4444444444444444444444444444444444444444444444444444444444444444_9\") as dave",
]

[scripts]
build = "coco compile"
test = '''
PASS=0
FAIL=0
check() {
    if echo "$2" | grep -qE "$3"; then
        echo "PASS: $1"; PASS=$((PASS+1))
    else
        echo "FAIL: $1"; FAIL=$((FAIL+1))
    fi
}
ALICE=1111111111111111111111111111111111111111111111111111111111111111
BOB=2222222222222222222222222222222222222222222222222222222222222222
CAROL=3333333333333333333333333333333333333333333333333333333333333333
DAVE=4444444444444444444444444444444444444444444444444444444444444444
GRANT=grt_${ALICE}_1
DELEGATION=del_${BOB}_1

coco compile >/dev/null 2>&1 || { echo "FAIL: compile"; exit 1; }

# Single-sender behaviour: the inline tests next to each endpoint.
UNIT=$(coco test --debug_pisa AuthorityRegistry 2>&1)
check "inline tests" "$UNIT" ' ([0-9]+) / \1 tests passed'

# Several accounts: the registry lab script.
OUT=$(coco lab run registry --storage-path "$(mktemp -d)" --no-color 2>&1)
check "grant is numbered in the grantor's account" "$OUT" "grant_id:${GRANT}$"
check "grant event goes to the grantor" "$OUT" "^>> \[0x${ALICE}\] context:orchard.example/shopping grant_id:${GRANT}$"
check "grant is stored and live" "$OUT" "^Execution Outputs \|\|\| found:true grant:0x[0-9a-f]+ revoked_at:0$"
check "delegation is numbered in the delegator's account" "$OUT" "delegation_id:${DELEGATION}$"
check "delegation event goes to the delegator" "$OUT" "^>> \[0x${BOB}\] delegatee:.* delegation_id:${DELEGATION} grant_id:${GRANT}$"
check "delegation is stored and live" "$OUT" "^Execution Outputs \|\|\| delegation:0x[0-9a-f]+ found:true revoked_at:0$"
check "grantee cannot revoke the grant" "$OUT" "error: ${GRANT} belongs to another account"
check "root grantor cannot revoke the delegation" "$OUT" "error: ${DELEGATION} belongs to another account"
check "delegator revokes the delegation" "$OUT" "^>> \[0x${BOB}\] delegation_id:${DELEGATION}$"
check "grantor revokes the grant" "$OUT" "^>> \[0x${ALICE}\] grant_id:${GRANT}$"
check "revocation time is recorded" "$OUT" "found:true grant:0x[0-9a-f]+ revoked_at:[1-9][0-9]*$"
check "missing grant reads as not found" "$OUT" "found:false grant:\[\] revoked_at:0$"
check "missing delegation reads as not found" "$OUT" "delegation:\[\] found:false revoked_at:0$"
check "events are emitted to the issuer's account" "$OUT" "Address: 0x${BOB}"
check "context must not be empty" "$OUT" "error: context must be 1 to 256 bytes"
check "grantees must not be empty" "$OUT" "error: grantees must hold 1 to 32 accounts"
check "scope must not be empty" "$OUT" "error: scope must hold 1 to 64 entries"
check "an entry needs an action" "$OUT" "error: scope\[0\].actions must hold 1 to 64 actions"
check "grant depth is capped" "$OUT" "error: max_delegation_depth must be at most 16"
check "grant_id must be a grant id" "$OUT" "error: grant_id is not a grant id"
check "below depth 1 the parent is a delegation" "$OUT" "error: parent_id must be a delegation id below depth 1"
check "delegation depth is capped" "$OUT" "error: depth must be 1 to 16"
check "a deeper delegation is numbered in its delegator's account" "$OUT" "delegation_id:del_${DAVE}_1$"
check "an unknown grant can't be revoked" "$OUT" "error: no grant grt_${DAVE}_9"
check "a delegation id isn't a grant" "$OUT" "error: no grant del_${DAVE}_1"
check "an unknown delegation can't be revoked" "$OUT" "error: no delegation del_${DAVE}_9"

echo ""
echo "Results: $PASS passed, $FAIL failed out of $((PASS+FAIL)) tests"
if [ "$FAIL" -gt 0 ]; then exit 1; fi
'''
