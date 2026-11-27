import unittest

from server import main


class LabelStudioPipelineTest(unittest.TestCase):
    def test_build_label_studio_task_payload_includes_audio_and_metadata(self):
        payload = main.build_label_studio_task_payload(
            audio_url="https://example.com/audio.wav",
            task_id="task-123",
            dataset_id="dataset-abc",
            language="eng",
            dialect="nigerian",
            metadata={"speaker_id": "s1"},
            assignee="annotators",
        )

        self.assertEqual(payload["id"], "task-123")
        self.assertEqual(payload["data"]["audio_url"], "https://example.com/audio.wav")
        self.assertEqual(payload["meta"]["dataset_id"], "dataset-abc")
        self.assertEqual(payload["meta"]["language"], "eng")
        self.assertEqual(payload["assignee"], "annotators")

    def test_filter_approved_label_studio_tasks_keeps_reviewed_results(self):
        tasks = [
            {"id": "task-1", "state": {"skipped": False}, "annotations": [{"result": [{"type": "choices", "value": "approved"}]}]},
            {"id": "task-2", "state": {"skipped": True}, "annotations": [{"result": [{"type": "choices", "value": "rejected"}]}]},
            {"id": "task-3", "state": {"skipped": False}, "annotations": []},
        ]

        approved = main.filter_approved_label_studio_tasks(tasks)
        self.assertEqual([row["task_id"] for row in approved], ["task-1"])


if __name__ == '__main__':
    unittest.main()
