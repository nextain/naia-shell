package land.naia.capacitor.ext;

import static org.junit.Assert.assertArrayEquals;
import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertNotNull;
import static org.junit.Assert.assertNull;
import static org.junit.Assert.assertTrue;
import static org.junit.Assert.fail;

import java.io.File;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.util.List;
import org.json.JSONObject;
import org.junit.Rule;
import org.junit.Test;
import org.junit.rules.TemporaryFolder;

/**
 * Executable JUnit 4 tests for {@link NaiaExtBridgePlugin} Android draft store
 * and validator seams (compiled and executed on Android Gradle CI runners).
 */
public class NaiaExtBridgeDraftStoreTest {
    @Rule
    public final TemporaryFolder tempFolder = new TemporaryFolder();

    private static final byte[] ZIP_BYTES = new byte[] {
        0x50, 0x4B, 0x03, 0x04, 0x14, 0x00, 0x00, 0x00
    };
    private static final byte[] OLE2_BYTES = new byte[] {
        (byte) 0xD0, (byte) 0xCF, 0x11, (byte) 0xE0,
        (byte) 0xA1, (byte) 0xB1, 0x1A, (byte) 0xE1
    };

    private static String makeNewDocKey(int index) {
        return String.format("new:00000000-0000-4000-8000-%012d", index);
    }

    private static JSONObject makeDraftRecord(String docKey, long docRevision, long savedAtMs) throws Exception {
        JSONObject record = new JSONObject();
        record.put("docKey", docKey);
        record.put("docRevision", docRevision);
        record.put("savedAtMs", savedAtMs);
        record.put("fileName", "draft-" + docRevision + ".docx");
        return record;
    }

    @Test
    public void parseDocRevisionAcceptsZeroAndOneAndRejectsInvalidValues() throws Exception {
        JSONObject rev0 = new JSONObject();
        rev0.put("docRevision", 0);
        assertEquals(Long.valueOf(0L), NaiaExtBridgePlugin.parseOptionalDocRevision(rev0, "docRevision"));
        assertEquals(0L, NaiaExtBridgePlugin.parseRequiredSafeInt(rev0, "docRevision"));

        JSONObject rev1 = new JSONObject();
        rev1.put("docRevision", 1);
        assertEquals(Long.valueOf(1L), NaiaExtBridgePlugin.parseOptionalDocRevision(rev1, "docRevision"));
        assertEquals(1L, NaiaExtBridgePlugin.parseRequiredSafeInt(rev1, "docRevision"));

        JSONObject boolTrue = new JSONObject();
        boolTrue.put("docRevision", true);
        try {
            NaiaExtBridgePlugin.parseOptionalDocRevision(boolTrue, "docRevision");
            fail("Expected boolean true to be rejected");
        } catch (IllegalArgumentException expected) {
            // expected
        }

        JSONObject boolFalse = new JSONObject();
        boolFalse.put("docRevision", false);
        try {
            NaiaExtBridgePlugin.parseRequiredSafeInt(boolFalse, "docRevision");
            fail("Expected boolean false to be rejected");
        } catch (IllegalArgumentException expected) {
            // expected
        }

        JSONObject negative = new JSONObject();
        negative.put("docRevision", -1);
        try {
            NaiaExtBridgePlugin.parseRequiredSafeInt(negative, "docRevision");
            fail("Expected negative integer to be rejected");
        } catch (IllegalArgumentException expected) {
            // expected
        }

        JSONObject fractional = new JSONObject();
        fractional.put("docRevision", 1.5);
        try {
            NaiaExtBridgePlugin.parseRequiredSafeInt(fractional, "docRevision");
            fail("Expected fractional double to be rejected");
        } catch (IllegalArgumentException expected) {
            // expected
        }
    }

    @Test
    public void matchesExtensionPairedMagicEnforcesZipAndOle2Pairing() {
        assertTrue(NaiaExtBridgePlugin.matchesExtensionPairedMagic(".docx", ZIP_BYTES));
        assertTrue(NaiaExtBridgePlugin.matchesExtensionPairedMagic(".hwpx", ZIP_BYTES));
        assertFalse(NaiaExtBridgePlugin.matchesExtensionPairedMagic(".docx", OLE2_BYTES));
        assertFalse(NaiaExtBridgePlugin.matchesExtensionPairedMagic(".hwpx", OLE2_BYTES));

        assertTrue(NaiaExtBridgePlugin.matchesExtensionPairedMagic(".hwp", OLE2_BYTES));
        assertFalse(NaiaExtBridgePlugin.matchesExtensionPairedMagic(".hwp", ZIP_BYTES));

        byte[] plainText = "not a zip".getBytes(StandardCharsets.UTF_8);
        assertFalse(NaiaExtBridgePlugin.matchesExtensionPairedMagic(".docx", plainText));
        assertFalse(NaiaExtBridgePlugin.matchesExtensionPairedMagic(".hwp", plainText));
    }

    @Test
    public void draftPutEvictsLeastRecentlyUsedEntryAfterDraftGetAndListsBySavedAtDesc() throws Exception {
        File appDir = tempFolder.newFolder("ext-drafts-lru");
        long baseTime = 1_700_000_000_000L;

        // Put 5 drafts (d1..d5) with increasing savedAtMs timestamps.
        for (int i = 1; i <= 5; i++) {
            String key = makeNewDocKey(i);
            long ts = baseTime + (i * 1_000L);
            JSONObject rec = makeDraftRecord(key, i - 1, ts);
            byte[] payload = ("draft-body-" + i).getBytes(StandardCharsets.UTF_8);
            NaiaExtBridgePlugin.draftPutInDir(appDir, rec, payload, ts, String.format("tok%02d", i));
        }

        // Read d1 (oldest-saved) at a newer timestamp -> updates d1.lastAccessedAtMs
        // WITHOUT mutating d1.record.savedAtMs.
        String key1 = makeNewDocKey(1);
        String key2 = makeNewDocKey(2);
        long readTime = baseTime + 10_000L;
        NaiaExtBridgePlugin.DraftGetResult read1 =
            NaiaExtBridgePlugin.draftGetInDir(appDir, key1, readTime);
        assertNotNull(read1);
        assertEquals(baseTime + 1_000L, read1.record.getLong("savedAtMs"));
        assertArrayEquals(
            "draft-body-1".getBytes(StandardCharsets.UTF_8),
            read1.bytes
        );

        // Put 6th draft (d6) -> must evict d2 (least recently used), NOT d1 (recently read).
        String key6 = makeNewDocKey(6);
        long put6Time = baseTime + 20_000L;
        NaiaExtBridgePlugin.draftPutInDir(
            appDir,
            makeDraftRecord(key6, 5, put6Time),
            "draft-body-6".getBytes(StandardCharsets.UTF_8),
            put6Time,
            "tok06"
        );

        assertNull(
            "d2 (least recently used) should have been evicted",
            NaiaExtBridgePlugin.draftGetInDir(appDir, key2, put6Time + 100L)
        );
        assertNotNull(
            "d1 (recently read via draftGet) must survive LRU eviction",
            NaiaExtBridgePlugin.draftGetInDir(appDir, key1, put6Time + 200L)
        );

        // draftList must return remaining 5 records ordered by savedAtMs DESC: d6, d5, d4, d3, d1.
        List<JSONObject> listed = NaiaExtBridgePlugin.draftListInDir(appDir, "new:", put6Time + 300L);
        assertEquals(5, listed.size());
        assertEquals(key6, listed.get(0).getString("docKey"));
        assertEquals(makeNewDocKey(5), listed.get(1).getString("docKey"));
        assertEquals(makeNewDocKey(4), listed.get(2).getString("docKey"));
        assertEquals(makeNewDocKey(3), listed.get(3).getString("docKey"));
        assertEquals(key1, listed.get(4).getString("docKey"));
        assertTrue(Files.exists(appDir.toPath()));
    }
}
