//! The script with a list, the hash a policy allows it by, and the check of a list. What it counts and sends, in
//! Chrome, is usage.test.mts's.

use super::*;

const LIST: &str = include_str!("../examples/usage.json");

/// A list of one probe of these fields, a good name and title among them unless they say others.
fn probe(fields: Value) -> String {
    let mut probe = json!({ "name": "take.kept", "title": "Kept a take", "on": "code" });
    for (key, value) in fields.as_object().unwrap() {
        probe[key] = value.clone();
    }
    json!({ "probes": [probe] }).to_string()
}

/// A list of probes named p1 to p9, and these funnels.
fn funnels(funnels: Value) -> String {
    let probe = |n| json!({ "name": format!("p{n}"), "title": "P", "on": "code" });
    let probes: Vec<Value> = (1..10).map(probe).collect();
    json!({ "probes": probes, "funnels": funnels }).to_string()
}

#[test]
fn the_script_is_one_line_with_what_a_page_needs_of_the_list() {
    let list = r#"{ "probes": [
        { "name": "a.b", "title": "Words for nerd", "on": "click a[title='</script><!--']", "page": "/x/" },
        { "name": "c", "title": "Words for nerd", "on": "code", "count": "time" }
      ], "funnels": [{ "title": "More words", "steps": ["a.b", "c"] }] }"#;
    let script = script(list);
    assert!(script.starts_with("(()=>{"), "{script}");
    assert!(!script.contains('\n'), "{script}");
    // Read as JSON, as a key's place says nothing: it is by name, or as written where a product's other crates turn on
    // serde_json's preserve_order, which cargo then builds this crate with too (crux#769).
    let given = script
        .rsplit_once("})();nerdUsage.start(")
        .and_then(|(_, given)| given.strip_suffix(");"))
        .unwrap_or_else(|| panic!("it does not end by starting with the list: {script}"));
    assert_eq!(
        serde_json::from_str::<Value>(given).expect(given),
        json!({ "probes": [
            { "name": "a.b", "on": "click a[title='</script><!--']", "page": "/x/" },
            { "name": "c", "on": "code", "count": "time" },
        ] })
    );
    // Nothing in it ends the element it is in, nor reads as the start of a comment.
    assert!(
        !script.contains("</") && !script.contains("<!--"),
        "{script}"
    );
    // What a page sends, and where; and small, as it may be in every page.
    for said in [
        "/nerd/event?visit=",
        "&browser=1",
        "sendBeacon",
        "webdriver",
    ] {
        assert!(script.contains(said), "{said} is not in {script}");
    }
    // usage.test.mts holds what it is compressed; this, that it isn't there by mistake in full.
    assert!(BUILT.len() < 3800, "{} bytes", BUILT.len());
}

/// What counts a thing read to its end goes only to a page whose list has one (crux#789), and there before the list.
#[test]
fn only_a_list_with_a_reach_is_served_what_counts_one() {
    let (first, second) = BUILT.trim_end().split_once('\n').expect("two lines");
    assert!(!second.contains('\n'), "a third line");
    let watches = "IntersectionObserver";
    assert!(!first.contains(watches) && second.contains(watches));
    for on in ["open", "code", "click .reach a", "input reach "] {
        let script = script(&probe(json!({ "on": on })));
        let rest = script.strip_prefix(first).expect(on);
        assert!(rest.starts_with("nerdUsage.start("), "{on}: {rest}");
    }
    let whole = format!("{first}\n{second}nerdUsage.start(");
    let one = json!({ "name": "a", "title": "A", "on": "open" });
    let read = json!({ "name": "b", "title": "B", "on": "reach .writing" });
    for list in [json!([one, read]), json!([read, one]), json!([read])] {
        let script = script(&json!({ "probes": list }).to_string());
        assert!(script.starts_with(&whole), "{script}");
    }
}

#[test]
fn the_hash_is_of_the_script_inline_and_the_file_is_the_script() {
    // A digest worked out apart from this crate: `printf %s 'alert(1);' | openssl dgst -sha256 -binary | base64`.
    assert_eq!(
        hash_of("alert(1);"),
        "sha256-5jFwrAK0UV47oFbVg/iCCBbxD8X1w+QvoOUepu4C2YA="
    );
    assert_eq!(hash(LIST), hash_of(&script(LIST)));
    let file = file(LIST);
    assert_eq!(file.path, PATH);
    assert_eq!(file.content_type, CONTENT_TYPE);
    assert_eq!(file.body, script(LIST).as_bytes());
}

/// The guide's list, as it is read there: the first block of JSON.
#[test]
fn the_guides_list_passes() {
    let guide = include_str!("../GUIDE.md");
    let (_, after) = guide
        .split_once("```json\n")
        .expect("the guide has a list in JSON");
    let (list, _) = after.split_once("\n```").expect("the list's block ends");
    assert_eq!(check(list), Ok(()));
    assert!(list.contains("\"on\": \"click "), "it shows a selector");
    assert_eq!(check(LIST), Ok(()));
}

#[test]
fn a_probe_as_the_list_may_have_it_passes() {
    for fields in [
        json!({}),
        json!({ "on": "open", "page": "/" }),
        json!({ "on": "click .press > b, #x", "count": "visit" }),
        json!({ "on": "input input[type='range']", "count": "every", "page": "/dusk/" }),
        json!({ "on": "reach .writing", "page": "/20" }),
        json!({ "on": "reach article > p:last-of-type", "count": "every" }),
        json!({ "count": "time" }),
        json!({ "name": "2fa.passed_-" }),
        json!({ "name": "loaded" }),
        json!({ "name": "a".repeat(64) }),
    ] {
        assert_eq!(check(&probe(fields.clone())), Ok(()), "{fields}");
    }
    let steps = |most: usize| (1..=most).map(|n| format!("p{n}")).collect::<Vec<_>>();
    let funnel = |most| json!({ "title": "F", "steps": steps(most) });
    assert_eq!(check(&funnels(json!([funnel(2), funnel(8)]))), Ok(()));
    assert_eq!(check(&funnels(json!(vec![funnel(2); 5]))), Ok(()));
    let many = |most: usize| {
        let probe = |n| json!({ "name": format!("p{n}"), "title": "P", "on": "code" });
        json!({ "probes": (0..most).map(probe).collect::<Vec<_>>() }).to_string()
    };
    assert_eq!(check(&many(40)), Ok(()));
    refused(&many(41), "it has 41 probes, where 40 is the most");
}

/// Fails unless the list is refused with this among what is wrong, by the check and by all that serves it.
fn refused(list: &str, why: &str) {
    let wrong = check(list).expect_err(list);
    assert!(
        wrong
            .lines()
            .any(|line| line.trim_start_matches("- ") == why),
        "{list} was refused with\n{wrong}\nand not\n{why}"
    );
    for panicked in [
        std::panic::catch_unwind(|| drop(file(list))),
        std::panic::catch_unwind(|| drop(script(list))),
        std::panic::catch_unwind(|| drop(hash(list))),
    ] {
        let said = panicked.expect_err(list);
        assert_eq!(said.downcast_ref::<String>(), Some(&wrong));
    }
}

#[test]
fn a_list_that_is_wrong_is_refused_and_says_which_probe_and_why() {
    let shape = "'s name is not an event's: lower-case letters, digits, dots, dashes and underscores, the first a \
                 letter or a digit, 64 at most";
    for (fields, why) in [
        (json!({ "name": 4 }), "probe number 1 has no name".into()),
        (json!({ "name": "Take kept" }), format!("probe \"Take kept\"{shape}")),
        (json!({ "name": ".take" }), format!("probe \".take\"{shape}")),
        (
            json!({ "name": "a".repeat(65) }),
            format!("probe {:?}{shape}", "a".repeat(65)),
        ),
        (
            json!({ "name": "load.lcp" }),
            "probe \"load.lcp\"'s name begins with load., as only the part load's events do".into(),
        ),
        (
            json!({ "title": " " }),
            "probe \"take.kept\" has no title, which nerd calls it by".into(),
        ),
        (
            json!({ "cuont": "every" }),
            "probe \"take.kept\" has a \"cuont\", where it may have name, title, on, count, page".into(),
        ),
        (
            json!({ "count": "each" }),
            "probe \"take.kept\"'s count is not visit, every or time".into(),
        ),
        (
            json!({ "on": "reach .a", "count": "time" }),
            "probe \"take.kept\" is counted by time, which takes on: code, as only a call says when it is on and off"
                .into(),
        ),
        (
            json!({ "on": "click .a", "count": "time" }),
            "probe \"take.kept\" is counted by time, which takes on: code, as only a call says when it is on and off"
                .into(),
        ),
    ] {
        refused(&probe(fields), &why);
    }
    for on in [
        "",
        "click",
        "click ",
        "input  ",
        "reach",
        "reach ",
        "change .a",
        "Open",
        "code x",
        "click .a\n.b",
    ] {
        let why = "probe \"take.kept\"'s on is not open, click SELECTOR, input SELECTOR, reach SELECTOR or code";
        refused(&probe(json!({ "on": on })), why);
    }
    for page in [
        json!("dusk/"),
        json!(""),
        json!("/dusk/?x=1"),
        json!("/#a"),
        json!(3),
    ] {
        let why = "probe \"take.kept\"'s page is not the start of a path, as /dusk/ is";
        refused(&probe(json!({ "page": page })), why);
    }
    refused("[]", "it is not an object with a list of probes");
    refused("{}", "it has no list of probes");
    refused(r#"{ "probes": ["a"] }"#, "probe number 1 is not an object");
    refused(
        r#"{ "probes": [], "funnel": [] }"#,
        "the list has a \"funnel\", where it may have probes, funnels",
    );
    let twice = json!({ "name": "a", "title": "A", "on": "open" });
    refused(
        &json!({ "probes": [twice, twice] }).to_string(),
        "probe \"a\" is there twice",
    );
    // All that is wrong is said at once.
    let two = check(&probe(json!({ "on": "x", "title": "" }))).unwrap_err();
    assert_eq!(two.lines().count(), 3, "{two}");
}

#[test]
fn a_funnel_that_is_wrong_is_refused() {
    let steps = |steps: Value| funnels(json!([{ "title": "F", "steps": steps }]));
    for (list, why) in [
        (funnels(json!({})), "its funnels are not a list"),
        (
            funnels(json!(vec![
                json!({ "title": "F", "steps": ["p1", "p2"] });
                6
            ])),
            "it has 6 funnels, where 5 is the most",
        ),
        (funnels(json!([4])), "funnel number 1 is not an object"),
        (
            funnels(json!([{ "steps": ["p1", "p2"] }])),
            "funnel number 1 has no title, which nerd calls it by",
        ),
        (
            funnels(json!([{ "title": "F", "steps": ["p1", "p2"], "name": "f" }])),
            "funnel \"F\" has a \"name\", where it may have title, steps",
        ),
        (
            steps(json!(["p1"])),
            "funnel \"F\" has 1 steps, where a funnel has 2 to 8",
        ),
        (
            steps(json!([
                "p1", "p2", "p3", "p4", "p5", "p6", "p7", "p8", "p9"
            ])),
            "funnel \"F\" has 9 steps, where a funnel has 2 to 8",
        ),
        (
            steps(json!(["p1", "take.kept"])),
            "funnel \"F\" has a step \"take.kept\", which no probe is named",
        ),
    ] {
        refused(&list, why);
    }
}
