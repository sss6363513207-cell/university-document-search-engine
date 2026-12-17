import tempfile
import shutil
import subprocess
import unittest
from pathlib import Path
from worker import normalize_tokens, process, verify_document, extract_text

class WorkerTests(unittest.TestCase):
    def test_normalization_and_positions_from_docx(self):
        from docx import Document
        with tempfile.TemporaryDirectory() as directory:
            filename = Path(directory) / 'notes.docx'
            document = Document()
            document.add_paragraph('Machine learning. MACHINE learning!')
            document.save(filename)
            result = process(filename)
            self.assertEqual(result['document_length'], 4)
            self.assertEqual(result['terms']['machine'], [0, 2])
            self.assertEqual(result['terms']['learning'], [1, 3])

    def test_pptx_extraction(self):
        from pptx import Presentation
        from pptx.util import Inches
        with tempfile.TemporaryDirectory() as directory:
            filename = Path(directory) / 'slides.pptx'
            deck = Presentation()
            slide = deck.slides.add_slide(deck.slide_layouts[6])
            shape = slide.shapes.add_textbox(Inches(1), Inches(1), Inches(7), Inches(2))
            shape.text = 'search engine university'
            deck.save(filename)
            self.assertIn('search engine university', extract_text(filename))
            self.assertEqual(verify_document(filename), '.pptx')

    def test_pdf_extraction(self):
        from reportlab.pdfgen import canvas
        with tempfile.TemporaryDirectory() as directory:
            filename = Path(directory) / 'sample.pdf'
            page = canvas.Canvas(str(filename))
            page.drawString(100, 720, 'machine learning lecture notes')
            page.save()
            result = process(filename)
            self.assertIn('machine', result['terms'])
            self.assertEqual(verify_document(filename), '.pdf')

    def test_corrupted_pdf_rejected(self):
        with tempfile.TemporaryDirectory() as directory:
            filename = Path(directory) / 'broken.pdf'
            filename.write_bytes(b'%PDF-1.7\nnot a real PDF')
            with self.assertRaises(Exception):
                verify_document(filename)

    def test_legacy_doc_ppt_if_libreoffice_available(self):
        if not shutil.which('soffice'):
            self.skipTest('Legacy Word/PowerPoint require soffice on PATH')
        from docx import Document
        from pptx import Presentation
        from pptx.util import Inches
        with tempfile.TemporaryDirectory() as directory:
            folder = Path(directory)
            doc = Document()
            doc.add_paragraph('legacy document searchable')
            doc.save(folder / 'old.docx')
            deck = Presentation()
            slide = deck.slides.add_slide(deck.slide_layouts[6])
            slide.shapes.add_textbox(Inches(1), Inches(1), Inches(6), Inches(1)).text = 'legacy slides searchable'
            deck.save(folder / 'old.pptx')
            for src, extension, term in [('old.docx', 'doc', 'document'), ('old.pptx', 'ppt', 'slides')]:
                command = ['soffice', f'-env:UserInstallation=file://{folder}/office-profile',
                           '--headless', '--convert-to', extension, '--outdir', str(folder), str(folder / src)]
                result = subprocess.run(command, capture_output=True, text=True, timeout=45)
                self.assertEqual(result.returncode, 0, result.stderr)
                legacy = folder / ('old.' + extension)
                self.assertTrue(legacy.exists())
                self.assertIn(term, process(legacy)['terms'])

    def test_unsupported_file(self):
        with tempfile.TemporaryDirectory() as directory:
            filename = Path(directory) / 'sample.exe'
            filename.write_bytes(b'hello')
            with self.assertRaises(ValueError):
                verify_document(filename)

    def test_normalization(self):
        self.assertEqual(normalize_tokens('Machine LEARNING!'), ['machine','learning'])

if __name__ == '__main__':
    unittest.main()
