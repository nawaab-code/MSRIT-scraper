"""PyInstaller entry point; use absolute imports outside package execution."""

import multiprocessing

from ocr_service.__main__ import main

if __name__ == "__main__":
    multiprocessing.freeze_support()
    main()
