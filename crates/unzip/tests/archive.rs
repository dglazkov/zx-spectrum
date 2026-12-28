//! Real archives from the Spectrum archive (spectrumcomputing.co.uk), fetched once by scripts/fixture and pinned by
//! hash. Each was picked for something a reader must get right: a data descriptor, a code page 437 name,
//! directories and stored entries, an archive of several files. A fixture that cannot be fetched is reported as
//! skipped, never passed.

use std::path::PathBuf;
use std::process::Command;

use unzip::{Archive, Kind, Method};

/// The fixture's bytes, or None (having said so) when it cannot be fetched here.
fn fixture(name: &str) -> Option<Vec<u8>> {
    let root = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../..");
    let out = Command::new(root.join("scripts/fixture")).arg(name).current_dir(&root).output().ok()?;
    if !out.status.success() {
        println!("SKIPPED: fixture {name} could not be fetched: {}", String::from_utf8_lossy(&out.stderr).trim());
        return None;
    }
    let path = String::from_utf8(out.stdout).ok()?;
    Some(std::fs::read(path.trim()).expect("a fetched fixture can be read"))
}

#[test]
fn saboteur_tzx_zip() {
    let Some(zip) = fixture("saboteur.tzx.zip") else { return };
    let a = Archive::new(&zip).unwrap();
    let files = a.spectrum_files().unwrap();
    let names: Vec<_> = files.iter().map(|f| (f.name.as_str(), f.kind, f.data.len())).collect();
    assert_eq!(names, [("Saboteur - Side 1.tzx", Kind::Tzx, 49_142), ("Saboteur - Side 2.tzx", Kind::Tzx, 47_973)]);
    // The same file the tape's own fixture is (that one taken out of this archive by Python's zipfile).
    if let Some(tzx) = fixture("saboteur.tzx") {
        assert_eq!(files[0].data, tzx);
    }
}

#[test]
fn a_data_descriptor() {
    // Written by Info-ZIP on Unix with bit 3 set: the local header has no CRC or sizes.
    let Some(zip) = fixture("mexican-adventure.sna.zip") else { return };
    let a = Archive::new(&zip).unwrap();
    let e = &a.entries()[0];
    assert_eq!(e.name, "MexicanAdventure.sna");
    assert_eq!(e.flags & 8, 8);
    assert_eq!(e.method, Method::Deflated);
    let files = a.spectrum_files().unwrap();
    assert_eq!(files.len(), 1);
    assert_eq!(files[0].kind, Kind::Sna);
    assert_eq!(files[0].data.len(), 49_179);
}

#[test]
fn a_code_page_437_name() {
    // "Aquanoids (versión reducida) beta2.6.tap", its ó stored as A2h by a DOS-era archiver.
    let Some(zip) = fixture("aquanoids-reduced.tap.zip") else { return };
    let a = Archive::new(&zip).unwrap();
    assert_eq!(a.entries()[0].raw_name[16], 0xA2);
    let files = a.spectrum_files().unwrap();
    let names: Vec<_> = files.iter().map(|f| (f.name.as_str(), f.kind)).collect();
    assert!(names.contains(&("Aquanoids (versión reducida) beta2.6.tap", Kind::Tap)), "{names:?}");
}

#[test]
fn directories_pictures_and_documents_beside_the_snapshots() {
    // Nine entries: a directory, four stored GIFs, two Word documents and two .z80 snapshots, all under a path.
    let Some(zip) = fixture("stab-des-druiden.z80.zip") else { return };
    let a = Archive::new(&zip).unwrap();
    assert_eq!(a.entries().len(), 9);
    assert_eq!(a.entries().iter().filter(|e| e.is_dir()).count(), 1);
    assert_eq!(a.entries().iter().filter(|e| e.method == Method::Stored).count(), 5);
    for e in a.entries() {
        assert_eq!(a.extract(e).unwrap().len() as u64, e.size, "{}", e.name);
    }
    let files = a.spectrum_files().unwrap();
    let names: Vec<_> = files.iter().map(|f| (f.name.rsplit('/').next().unwrap(), f.kind)).collect();
    assert_eq!(names, [("Druide.z80", Kind::Z80), ("D11.z80", Kind::Z80)]);
}

/// What `spectrum_files` reads and extracts in all, at most (`MOST_TO_SNIFF`).
const MOST: usize = 64 << 20;

/// Deflate that says nothing at length: `blocks` empty stored blocks, five bytes each, the last marked final. It
/// inflates to 0 bytes, and only once all of it is read.
fn empty_blocks(blocks: usize) -> Vec<u8> {
    let mut run = [0x00, 0x00, 0x00, 0xFF, 0xFF].repeat(blocks);
    let last = run.len() - 5;
    run[last] = 0x01;
    run
}

/// A tape of one block, the smallest there is: a flag byte and its checksum.
const TAP: [u8; 4] = [0x02, 0x00, 0xFF, 0xFF];

/// An archive of `sharers` entries that all say they are 0 bytes and all have `run` for their data, there once,
/// and then `game.tap`, stored. `zip64_claim` is a compressed size for the sharers to claim, by Zip64, in place of
/// the run's own.
fn sharing_zip(run: &[u8], sharers: usize, zip64_claim: Option<u64>) -> Vec<u8> {
    let local = |method: u16, name: &str, data: &[u8]| {
        let mut h = b"PK\x03\x04\x14\0\0\0".to_vec();
        h.extend(method.to_le_bytes());
        h.extend([0; 16]); // The time, CRC and sizes, which the directory gives.
        h.extend((name.len() as u16).to_le_bytes());
        h.extend([0; 2]);
        h.extend(name.as_bytes());
        h.extend(data);
        h
    };
    let central = |method: u16, name: &str, crc: u32, packed: u32, size: u32, extra: &[u8], offset: u32| {
        let mut h = b"PK\x01\x02\x14\0\x14\0\0\0".to_vec();
        h.extend(method.to_le_bytes());
        h.extend([0; 4]);
        h.extend([crc, packed, size].iter().flat_map(|x| x.to_le_bytes()));
        h.extend((name.len() as u16).to_le_bytes());
        h.extend((extra.len() as u16).to_le_bytes());
        h.extend([0; 10]);
        h.extend(offset.to_le_bytes());
        h.extend(name.as_bytes());
        h.extend(extra);
        h
    };

    let mut zip = local(8, "a", run);
    let tap_at = zip.len() as u32;
    zip.extend(local(0, "game.tap", &TAP));
    let directory_at = zip.len() as u32;
    let (packed, extra) = match zip64_claim {
        Some(claim) => (0xFFFF_FFFF, [&[1, 0, 8, 0][..], &claim.to_le_bytes()].concat()),
        None => (run.len() as u32, Vec::new()),
    };
    for i in 0..sharers {
        zip.extend(central(8, &format!("{i}"), 0, packed, 0, &extra, 0));
    }
    let tap_len = TAP.len() as u32;
    zip.extend(central(0, "game.tap", unzip::crc32(&TAP), tap_len, tap_len, &[], tap_at));
    let directory_len = zip.len() as u32 - directory_at;
    let entries = (sharers as u16 + 1).to_le_bytes();
    zip.extend(b"PK\x05\x06\0\0\0\0");
    zip.extend([entries, entries].concat());
    zip.extend([directory_len, directory_at].iter().flat_map(|x| x.to_le_bytes()));
    zip.extend([0; 2]);
    zip
}

fn names(zip: &[u8]) -> Vec<String> {
    unzip::spectrum_files(zip).unwrap().into_iter().map(|f| f.name).collect()
}

#[test]
fn entries_that_share_data_and_come_out_empty_count_by_what_is_read() {
    let run = empty_blocks((1 << 20) / 5);
    let most = MOST / run.len();
    assert!(most * run.len() + TAP.len() <= MOST, "the tape fits after {most} of them");

    // Each sharer is sound, so what follows is about how many are read and not about damage.
    let zip = sharing_zip(&run, most, None);
    let a = Archive::new(&zip).unwrap();
    assert_eq!(a.entries().len(), most + 1);
    assert_eq!(a.extract(&a.entries()[0]).unwrap(), []);

    assert_eq!(names(&zip), ["game.tap"], "64 MB of them are read, and then the tape");
    assert_eq!(names(&sharing_zip(&run, most + 1, None)), [""; 0], "one more is past 64 MB: it stops before the tape");
}

#[test]
fn a_claimed_compressed_size_counts_as_no_more_than_the_archive() {
    // Data that runs past the archive's end is not read, and claiming it hides nothing that comes after.
    let run = empty_blocks(100);
    for claim in [MOST as u64, MOST as u64 + 1, u64::MAX] {
        let zip = sharing_zip(&run, 3, Some(claim));
        assert_eq!(Archive::new(&zip).unwrap().entries()[0].compressed_size, claim);
        assert_eq!(names(&zip), ["game.tap"], "claiming {claim}");
    }
}

#[test]
fn an_entry_of_more_than_64_mb_packed_is_passed_over() {
    // As one that extracts to more is: it is not read, so it takes nothing from what comes after it.
    let zip = sharing_zip(&empty_blocks(MOST / 5 + 1), 2, None);
    assert_eq!(names(&zip), ["game.tap"]);
}
