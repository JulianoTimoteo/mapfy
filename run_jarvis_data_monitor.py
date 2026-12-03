#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
run_jarvis_data_monitor.py
===========================
Loop autônomo de monitoramento contínuo do Jarvis Data
Verificação: A cada 15 minutos (900 segundos)
Término programado: 21/11/2026 às 23:59:59 (horário de Brasília)
"""

import time
from datetime import datetime
from pathlib import Path
from monitor_mapfy_integrity import run_audit_cycle, logger

TARGET_END = datetime(2026, 11, 21, 23, 59, 59)
INTERVAL_SECONDS = 900  # 15 minutos

def main():
    logger.info(">>> MONITOR CONTÍNUO JARVIS DATA ATIVADO <<<")
    logger.info(f"Horário de término programado: {TARGET_END.strftime('%d/%m/%Y %H:%M:%S')}")
    logger.info(f"Intervalo entre verificações: {INTERVAL_SECONDS // 60} minutos.")

    while True:
        now = datetime.now()
        if now > TARGET_END:
            logger.info("Horário limite de monitoramento alcançado (21/11/2026 23:59:59). Encerrando monitoramento contínuo.")
            break

        try:
            run_audit_cycle()
        except Exception as e:
            logger.error(f"Erro inesperado no ciclo de auditoria: {e}")

        # Aguarda próximo ciclo ou até o término
        now = datetime.now()
        remaining = (TARGET_END - now).total_seconds()
        if remaining <= 0:
            break
        sleep_time = min(INTERVAL_SECONDS, remaining)
        logger.info(f"Próxima auditoria em {int(sleep_time // 60)} min ({int(sleep_time)}s)...")
        time.sleep(sleep_time)

if __name__ == "__main__":
    main()
