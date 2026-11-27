import tempfile
import unittest
from pathlib import Path

from server import main


class ManifestPackageTest(unittest.TestCase):
    def test_manifest_create_accepts_package_format(self):
        payload = main.ManifestCreate(project_id='proj_123', package_format='zip')
        self.assertEqual(payload.project_id, 'proj_123')
        self.assertEqual(payload.package_format, 'zip')

    def test_dataset_create_accepts_version_metadata(self):
        payload = main.DatasetCreate(
            project_id='proj_123',
            name='Dialect Dataset',
            version='v2.1',
            metadata={'release_notes': 'Versioned export package'}
        )
        self.assertEqual(payload.version, 'v2.1')
        self.assertEqual(payload.metadata['release_notes'], 'Versioned export package')

    def test_create_schema_adds_dataset_version_column(self):
        original_sqlite = main.USE_SQLITE
        original_repo_root = main.REPO_ROOT
        original_db_path = main.DB_PATH
        try:
            with tempfile.TemporaryDirectory() as tmpdir:
                main.USE_SQLITE = True
                main.REPO_ROOT = Path(tmpdir)
                main.DB_PATH = main.REPO_ROOT / 'data' / 'audio-label.db'
                main.REPO_ROOT.mkdir(parents=True, exist_ok=True)
                with main._db() as conn:
                    conn.execute("""
                        CREATE TABLE datasets (
                            id TEXT PRIMARY KEY,
                            project_id TEXT NOT NULL,
                            name TEXT NOT NULL,
                            description TEXT NOT NULL DEFAULT '',
                            language TEXT NOT NULL DEFAULT '',
                            region TEXT NOT NULL DEFAULT '',
                            schema_version TEXT NOT NULL DEFAULT 'v1',
                            status TEXT NOT NULL DEFAULT 'draft',
                            sample_count INTEGER NOT NULL DEFAULT 0,
                            quality_score REAL NOT NULL DEFAULT 0,
                            license TEXT NOT NULL DEFAULT 'restricted',
                            consent_required INTEGER NOT NULL DEFAULT 1,
                            metadata TEXT NOT NULL DEFAULT '{}',
                            created_by TEXT NOT NULL,
                            created_at TEXT NOT NULL DEFAULT (datetime('now'))
                        )
                    """)
                    conn.commit()
                main._create_schema()
                with main._db() as conn:
                    cols = conn.execute("PRAGMA table_info('datasets')").fetchall()
                    names = {row[1] for row in cols}
                self.assertIn('version', names)
        finally:
            main.USE_SQLITE = original_sqlite
            main.REPO_ROOT = original_repo_root
            main.DB_PATH = original_db_path

    def test_dataset_package_metadata_includes_bundle_info(self):
        metadata = main._build_dataset_package_metadata(
            project_name='Dialect Sprint',
            dataset_name='Dialect Bundle',
            version='v2.1',
            description='Ready-to-train package',
            task_count=7,
            release_notes='Initial release',
            include_audio=True,
        )
        self.assertEqual(metadata['dataset_version'], 'v2.1')
        self.assertEqual(metadata['task_count'], 7)
        self.assertEqual(metadata['release_notes'], 'Initial release')
        self.assertTrue(metadata['include_audio'])
        self.assertIn('package_name', metadata)

    def test_manifest_transcript_alignment_keeps_source_and_corrected_text(self):
        alignment = main._build_transcript_alignment(
            {'transcript': 'hello wrld'},
            {'transcript_corrected': 'hello world'}
        )
        self.assertEqual(alignment['source_transcript'], 'hello wrld')
        self.assertEqual(alignment['corrected_transcript'], 'hello world')
        self.assertEqual(alignment['alignment_status'], 'aligned')


if __name__ == '__main__':
    unittest.main()
