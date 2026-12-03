# Espelho sincronizado de Server_Funcionando/server/pdf_cache_manager.py
from pathlib import Path
import importlib.util

_prod = Path(r"C:\Users\julianotimoteo\OneDrive - Pitangueiras Acucar e Alcool Ltda (1)\Server_Funcionando\server\pdf_cache_manager.py")
if _prod.is_file():
    _spec = importlib.util.spec_from_file_location("pdf_cache_manager", str(_prod))
    _mod = importlib.util.module_from_spec(_spec)
    _spec.loader.exec_module(_mod)
    globals().update({k: v for k, v in vars(_mod).items() if not k.startswith("__")})
