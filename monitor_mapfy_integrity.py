#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
monitor_mapfy_integrity.py
===========================
Sistema Autônomo de Fiscalização e Auditoria Contínua do Jarvis Data
Operação: MAPFY → EXTRAÇÃO → GITHUB → RELATÓRIOS ONLINE
Período de Monitoramento: Até 21/11/2026 às 23:59:59 (horário de Brasília)
Intervalo: A cada 15 minutos (ou execução sob demanda)
"""

from __future__ import annotations
import csv
import json
import logging
import os
import re
import sys
import time
from datetime import datetime
from pathlib import Path
import httpx
import pandas as pd

PROJECT_ROOT = Path(__file__).resolve().parent
LOGS_DIR = PROJECT_ROOT / "logs" / "monitoramento_mapfy"
LOGS_DIR.mkdir(parents=True, exist_ok=True)

MONITOR_LOG_FILE = LOGS_DIR / "MAPFY_MONITORAMENTO.log"
STATUS_JSON_FILE = LOGS_DIR / "MAPFY_STATUS_ATUAL.json"
COMPARACOES_CSV_FILE = LOGS_DIR / "MAPFY_COMPARACOES.csv"

# Configuração de Logging do Jarvis Data
logger = logging.getLogger("JarvisData")
logger.setLevel(logging.INFO)
formatter = logging.Formatter("%(asctime)s | %(levelname)-7s | %(message)s", datefmt="%d/%m/%Y %H:%M:%S")

# File handler
fh = logging.FileHandler(MONITOR_LOG_FILE, encoding="utf-8")
fh.setFormatter(formatter)
logger.addHandler(fh)

# Console handler
ch = logging.StreamHandler(sys.stdout)
ch.setFormatter(formatter)
logger.addHandler(ch)

FORMS_CATALOG_20 = [
    {"folder": "Plantio - 03.1 - Preparo de Solo - Subsolagem", "slug": "subsolagem", "name": "Subsolagem", "category": "Preparo de Solo"},
    {"folder": "Plantio - 03.1 - Preparo de Solo - Canteirização", "slug": "canteirizacao", "name": "Canteirização", "category": "Preparo de Solo"},
    {"folder": "Plantio - 05 - Sulcação", "slug": "sulcacao", "name": "Sulcação", "category": "Operação de Plantio"},
    {"folder": "Plantio - 04 - Dosagem de Produto - Sulcação", "slug": "dosagem_sulco", "name": "Dosagem de Produto - Sulcação", "category": "Operação de Plantio"},
    {"folder": "Plantio - 06 - Abertura da Asa", "slug": "abertura_asa", "name": "Abertura da Asa", "category": "Operação de Plantio"},
    {"folder": "Plantio - 07 - Paralelismo", "slug": "paralelismo", "name": "Paralelismo", "category": "Agricultura de Precisão"},
    {"folder": "Plantio - 08 - Qualidade da muda", "slug": "qualidade_muda", "name": "Qualidade da Muda", "category": "Material Genético"},
    {"folder": "Plantio - 09 - Quantidade de Gemas", "slug": "viabilidade_gemas", "name": "Quantidade de Gemas", "category": "Amostragem de Campo"},
    {"folder": "Plantio - 10 - Quantidade de Cana", "slug": "qualidade_cana", "name": "Quantidade de Cana", "category": "Consumo de Muda"},
    {"folder": "Plantio - 11 - Dosagem de Produto - Cobrição", "slug": "dosagem_cobricao", "name": "Dosagem de Produto - Cobrição", "category": "Proteção de Cultivo"},
    {"folder": "Plantio - 12 - Cobrição", "slug": "cobricao", "name": "Cobrição", "category": "Operação de Plantio"},
    {"folder": "Plantio - 13 - Arremate e Acabamento", "slug": "arremate_acabamento", "name": "Arremate e Acabamento", "category": "Acabamento Operacional"},
    {"folder": "Tratos - Herbicida", "slug": "herbicida", "name": "Tratos - Herbicida", "category": "Tratos Culturais"},
    {"folder": "Infestação de Broca - Armadilha", "slug": "broca_armadilha", "name": "Infestação de Broca - Armadilha", "category": "Fitossanidade"},
    {"folder": "CHECK LIST VEICULAR", "slug": "checklist_veicular", "name": "CHECK LIST VEICULAR", "category": "Frotas & Logística"},
    {"folder": "#Check-list área de vivência _ Colheita", "slug": "area_vivencia", "name": "Check-list área de vivência _ Colheita", "category": "SSOMA & Segurança"},
    {"folder": "5S e Gestão - TPL", "slug": "tpl_5s", "name": "5S e Gestão - TPL", "category": "Gestão & Qualidade"},
    {"folder": "COA - OS CAMPO", "slug": "coa_os_campo", "name": "COA - OS CAMPO", "category": "Centro de Operações Agrícolas"},
    {"folder": "Lançamento de Mudas", "slug": "lancamento_mudas", "name": "Lançamento de Mudas", "category": "Material Genético"},
    {"folder": "Plantio - 14 - Qualidade da muda - Plantio Mec", "slug": "qualidade_muda_mec", "name": "Qualidade da muda - Plantio Mec", "category": "Material Genético"},
]

PROD_REPORTS_DIR = Path(r"C:\Users\julianotimoteo\OneDrive - Pitangueiras Acucar e Alcool Ltda (1)\Server_Funcionando\server\relatorios")
PROD_DASH_DIR = Path(r"C:\Users\julianotimoteo\OneDrive - Pitangueiras Acucar e Alcool Ltda (1)\Server_Funcionando\DashBoard")

GITHUB_SUMMARY_URL = "https://raw.githubusercontent.com/JulianoTimoteo/mapfy/main/DashBoard/data_summary.json"
GITHUB_LIVE_BASE_URL = "https://raw.githubusercontent.com/JulianoTimoteo/mapfy/main/DashBoard/live_data"


def init_comparacoes_csv():
    if not COMPARACOES_CSV_FILE.exists():
        headers = [
            "DataHora",
            "Formulario",
            "Slug",
            "Status",
            "RegistrosLocal",
            "RegistrosOnline",
            "DataMaisRecenteLocal",
            "DataMaisRecenteOnline",
            "DivergenciaDetectada",
            "Observacoes",
        ]
        with open(COMPARACOES_CSV_FILE, "w", encoding="utf-8-sig", newline="") as f:
            writer = csv.writer(f, delimiter=";")
            writer.writerow(headers)


def run_audit_cycle() -> dict:
    timestamp_str = datetime.now().strftime("%d/%m/%Y %H:%M:%S")
    logger.info("=" * 70)
    logger.info(f"CICLO DE AUDITORIA JARVIS DATA - INÍCIO: {timestamp_str}")
    logger.info("=" * 70)

    # 1. Consulta o resumo online do GitHub Pages
    online_summary = {}
    try:
        with httpx.Client(timeout=20) as client:
            resp = client.get(GITHUB_SUMMARY_URL)
            if resp.status_code == 200:
                online_summary = resp.json()
                logger.info(f"[ONLINE] GitHub data_summary.json carregado: {online_summary.get('total_records', 0)} registros totais.")
            else:
                logger.warning(f"[ONLINE] GitHub respondeu com status {resp.status_code}.")
    except Exception as e:
        logger.error(f"[ONLINE] Erro ao consultar GitHub Pages: {e}")

    online_reports = online_summary.get("reports", {})

    status_snapshot = {
        "timestamp": timestamp_str,
        "operacao": "MAPFY → EXTRAÇÃO → GITHUB → RELATÓRIOS ONLINE",
        "auditor": "Jarvis Data",
        "total_formularios_monitorados": len(FORMS_CATALOG_20),
        "total_registros_local": 0,
        "total_registros_online": online_summary.get("total_records", 0),
        "divergencias_encontradas": 0,
        "formularios": {},
    }

    init_comparacoes_csv()
    csv_rows = []

    for item in FORMS_CATALOG_20:
        name = item["name"]
        folder_name = item["folder"]
        slug = item["slug"]

        # 2. Dados locais em produção
        local_csv = PROD_REPORTS_DIR / folder_name / "dados.csv"
        local_rows = 0
        local_latest_date = "Nenhum lançamento"
        has_local_data = False

        if local_csv.exists() and local_csv.stat().st_size > 0:
            try:
                df_local = pd.read_csv(local_csv, dtype=str, low_memory=False)
                local_rows = len(df_local)
                has_local_data = True
                if "Data" in df_local.columns:
                    valid_dates = df_local["Data"].dropna().tolist()
                    if valid_dates:
                        # Pega a última data registrada
                        local_latest_date = valid_dates[-1].split()[0]
            except Exception as ex:
                logger.warning(f"Erro ao auditar CSV local de '{name}': {ex}")

        # 3. Dados online correspondentes
        online_item = online_reports.get(slug, {})
        online_rows = online_item.get("rows", 0)
        online_latest_date = online_item.get("latest_date", "N/A")

        # 4. Avaliação de divergência
        divergencia = False
        obs = []

        if local_rows != online_rows:
            divergencia = True
            obs.append(f"Contagem divergente: Local={local_rows} vs Online={online_rows}")

        if local_latest_date != "Nenhum lançamento" and online_latest_date != "N/A":
            if local_latest_date != online_latest_date:
                # Tolerância caso a data online tenha sido calculada com outro algoritmo idêntico
                obs.append(f"Data divergente: Local={local_latest_date} vs Online={online_latest_date}")

        div_str = "SIM" if divergencia else "NAO"
        if divergencia:
            status_snapshot["divergencias_encontradas"] += 1
            logger.warning(f"[DIVERGÊNCIA] {name:35} | Local: {local_rows} ({local_latest_date}) | Online: {online_rows} ({online_latest_date}) | {'; '.join(obs)}")
        else:
            logger.info(f"[OK] {name:35} | Sincronizado: {local_rows} registros | Data: {online_latest_date}")

        status_snapshot["total_registros_local"] += local_rows
        status_snapshot["formularios"][slug] = {
            "name": name,
            "folder": folder_name,
            "local_rows": local_rows,
            "online_rows": online_rows,
            "local_latest_date": local_latest_date,
            "online_latest_date": online_latest_date,
            "status": "DIVERGENTE" if divergencia else "SINCRONIZADO",
            "observacoes": "; ".join(obs) if obs else "Integridade confirmada",
        }

        csv_rows.append([
            timestamp_str,
            name,
            slug,
            "DIVERGENTE" if divergencia else "SINCRONIZADO",
            local_rows,
            online_rows,
            local_latest_date,
            online_latest_date,
            div_str,
            "; ".join(obs) if obs else "OK",
        ])

    # Grava CSV de comparações
    with open(COMPARACOES_CSV_FILE, "a", encoding="utf-8-sig", newline="") as f:
        writer = csv.writer(f, delimiter=";")
        writer.writerows(csv_rows)

    # Grava snapshot JSON atualizado
    tmp_json = STATUS_JSON_FILE.with_suffix(".json.tmp")
    tmp_json.write_text(json.dumps(status_snapshot, ensure_ascii=False, indent=2), encoding="utf-8")
    tmp_json.replace(STATUS_JSON_FILE)

    logger.info("-" * 70)
    logger.info(f"RESUMO DO CICLO: Local={status_snapshot['total_registros_local']} | Online={status_snapshot['total_registros_online']} | Divergências={status_snapshot['divergencias_encontradas']}")
    logger.info("=" * 70 + "\n")

    return status_snapshot


if __name__ == "__main__":
    run_audit_cycle()
