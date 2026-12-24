#!/usr/bin/env python3
"""Run the repair evaluation cases against a real running Atoms app.

Usage:
  python3 scripts/eval/run_cases.py --validate-only
  BASE_URL=http://127.0.0.1:3100 DB_PATH=/tmp/eval.db python3 scripts/eval/run_cases.py \
      --runs 3 --out-json docs/eval/baseline.json --out-md docs/eval/baseline.md

Normally started by scripts/eval/run.mjs, which boots the app with an isolated
DB and the real model configuration loaded from .env.local.
"""

from __future__ import annotations

import argparse
import json
import os
import re
import sqlite3
import subprocess
import sys
import time
import uuid
from datetime import datetime, timezone
from pathlib import Path

from playwright.sync_api import sync_playwright

from oracles import evaluate_oracle

ROOT = Path(__file__).resolve().parents[2]
DEFAULT_CASES_DIR = ROOT / "scripts" / "eval" / "cases"


def load_cases(cases_dir: Path, only: list[str] | None = None) -> list[dict]:
    cases = []
    for path in sorted(cases_dir.glob("*.json")):
        case = json.loads(path.read_text(encoding="utf-8"))
        html_rel = case.get("startingHtml")
        if not html_rel:
            raise ValueError(f"{path.name}: 缺少 startingHtml")
        html_path = (cases_dir / html_rel).resolve()
        case["_html"] = html_path.read_text(encoding="utf-8")
        case["_path"] = str(path.relative_to(ROOT)) if path.is_relative_to(ROOT) else str(path)
        cases.append(case)
    if only:
        wanted = set(only)
        cases = [c for c in cases if c["id"] in wanted]
        missing = wanted - {c["id"] for c in cases}
        if missing:
            raise ValueError(f"找不到案例: {', '.join(sorted(missing))}")
    if not cases:
        raise ValueError(f"没有找到案例: {cases_dir}")
    return cases


def synthesize_report(case: dict) -> dict:
    flows = case.get("startingFlows") or []
    checks = [
        {
            "id": "open",
            "title": "打开后正常显示",
            "kind": "generic",
            "status": "passed",
            "detail": f"标题：{case.get('title', case['id'])}",
        }
    ]
    for flow in flows:
        checks.append(
            {
                "id": f"flow-{flow['id']}",
                "title": flow.get("title", flow["id"]),
                "kind": "flow",
                "status": "passed",
                **({"criterion": flow["criterion"]} if flow.get("criterion") else {}),
                "flowId": flow["id"],
            }
        )
    return {
        "ok": True,
        "verdict": "passed",
        "durationMs": 0,
        "flowsCount": len(flows),
        "checks": checks,
    }


def git_info() -> dict:
    def run(args: list[str]) -> str | None:
        try:
            return subprocess.run(args, cwd=ROOT, capture_output=True, text=True, timeout=5).stdout.strip() or None
        except Exception:
            return None

    return {"commit": run(["git", "rev-parse", "--short", "HEAD"]), "branch": run(["git", "rev-parse", "--abbrev-ref", "HEAD"])}


def resolved_escalation_model(default_model: str) -> str | None:
    """与 lib/llm.ts 的模型档位解析保持一致，仅用于报告展示。"""
    raw = (os.environ.get("LLM_ESCALATION_MODEL") or "").strip()
    if re.match(r"^(off|none|false|0)$", raw, re.I):
        return None
    if raw:
        return None if raw == default_model else raw
    base_url = os.environ.get("LLM_BASE_URL") or ""
    if "deepseek" in base_url and default_model != "deepseek-v4-pro":
        return "deepseek-v4-pro"
    return None


def detail_of(page, pid: str) -> dict:
    return page.evaluate(
        "async (id) => (await (await fetch(`/api/projects/${id}`)).json())",
        pid,
    )


def seed_project(page, case: dict, db_path: str) -> str:
    """Create a project owner via API, then seed its starting version directly in the isolated DB."""
    page.goto(os.environ["BASE_URL"], wait_until="domcontentloaded")
    page.wait_for_timeout(500)
    pid = page.evaluate(
        """async (prompt) => {
          const res = await fetch('/api/projects', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ prompt }),
          });
          if (!res.ok) throw new Error('创建评测项目失败: ' + res.status);
          return (await res.json()).id;
        }""",
        case["requirement"],
    )
    flows = case.get("startingFlows") or []
    report = case.get("startingReport") or synthesize_report(case)
    version_id = str(uuid.uuid4())
    now = int(time.time() * 1000)
    db = sqlite3.connect(db_path, timeout=15)
    try:
        db.execute(
            "INSERT INTO versions (id, project_id, seq, run_id, html, summary, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
            (version_id, pid, 1, None, case["_html"], "起始版本", now + 10),
        )
        db.execute(
            "INSERT INTO version_checks (version_id, flows, report, created_at) VALUES (?, ?, ?, ?)",
            (version_id, json.dumps(flows, ensure_ascii=False), json.dumps(report, ensure_ascii=False), now + 10),
        )
        db.execute("UPDATE projects SET current_version_id = ?, status = 'ready' WHERE id = ?", (version_id, pid))
        for key, value in (case.get("startingData") or {}).items():
            db.execute(
                "INSERT OR REPLACE INTO app_data (project_id, key, value, updated_at) VALUES (?, ?, ?, ?)",
                (pid, key, json.dumps(value, ensure_ascii=False), now + 10),
            )
        db.execute(
            "INSERT INTO messages (id, project_id, role, content, created_at) VALUES (?, ?, 'assistant', ?, ?)",
            (str(uuid.uuid4()), pid, "已生成版本 1，可以在右侧试用。", now + 20),
        )
        db.commit()
    finally:
        db.close()
    return pid


def open_project(page, pid: str) -> None:
    page.goto("about:blank")
    page.goto(f"{os.environ['BASE_URL']}/#{pid}", wait_until="domcontentloaded")
    page.get_by_placeholder("描述要修改的地方").wait_for(timeout=20000)
    try:
        page.locator("iframe[title='应用预览']").wait_for(timeout=10000)
    except Exception:
        pass
    # 给预览桥接一点时间上报运行报错（例如 runtime-error 案例）
    page.wait_for_timeout(900)


def wait_for_round(page, pid: str, before_run_ids: set[str], timeout_s: float) -> tuple[dict, list[dict]]:
    deadline = time.time() + timeout_s
    last: dict | None = None
    while time.time() < deadline:
        try:
            last = detail_of(page, pid)
        except Exception as error:  # noqa: BLE001
            last = {"_error": str(error)}
        if last and "runs" in last:
            new_runs = [r for r in last.get("runs", []) if r["id"] not in before_run_ids]
            if new_runs and all(r["status"] != "running" for r in new_runs) and last.get("pendingCandidate") is None:
                return last, new_runs
        page.wait_for_timeout(500)
    raise TimeoutError(f"等待任务结束超时（{timeout_s}s）；最近状态：{json.dumps(last, ensure_ascii=False)[:800] if last else '无'}")


def send_feedback(page, prompt: str) -> None:
    page.wait_for_function(
        """() => {
          const t = Array.from(document.querySelectorAll('textarea, input')).find(
            (x) => (x.placeholder || '').includes('描述要修改的地方'),
          );
          return !!t && !t.disabled && !t.readOnly;
        }""",
        timeout=15000,
    )
    box = page.get_by_placeholder("描述要修改的地方")
    box.fill(prompt)
    page.get_by_role("button", name="发送").click()


def latest_candidate(page, run_id: str) -> dict | None:
    try:
        return page.evaluate(
            """async (rid) => {
              const res = await fetch(`/api/runs/${rid}/candidate`);
              if (!res.ok) return null;
              const data = await res.json();
              return data && typeof data.html === 'string' ? data : null;
            }""",
            run_id,
        )
    except Exception:
        return None


def usage_for_runs(db_path: str, run_ids: list[str], default_model: str) -> dict:
    if not run_ids:
        return {"promptTokens": 0, "completionTokens": 0, "tokens": 0, "calls": 0, "durationMs": 0, "models": {}, "strongCalls": 0}
    db = sqlite3.connect(db_path, timeout=15)
    try:
        cols = {row[1] for row in db.execute("PRAGMA table_info(usage_log)")}
        placeholders = ",".join("?" for _ in run_ids)
        has_model = "model" in cols
        if has_model:
            rows = db.execute(
                f"SELECT COALESCE(model, ?), COUNT(*), COALESCE(SUM(prompt_tokens), 0), COALESCE(SUM(completion_tokens), 0), COALESCE(SUM(duration_ms), 0) "
                f"FROM usage_log WHERE run_id IN ({placeholders}) GROUP BY COALESCE(model, ?)",
                [default_model, *run_ids, default_model],
            ).fetchall()
            models = {}
            prompt = completion = calls = duration = 0
            for model, n, p, c, d in rows:
                models[model] = models.get(model, 0) + n
                calls += n
                prompt += p
                completion += c
                duration += d
            strong_calls = sum(n for model, n in models.items() if model and model != default_model)
            return {
                "promptTokens": int(prompt),
                "completionTokens": int(completion),
                "tokens": int(prompt + completion),
                "calls": int(calls),
                "durationMs": int(duration),
                "models": models,
                "strongCalls": int(strong_calls),
            }
        row = db.execute(
            f"SELECT COUNT(*), COALESCE(SUM(prompt_tokens), 0), COALESCE(SUM(completion_tokens), 0), COALESCE(SUM(duration_ms), 0) "
            f"FROM usage_log WHERE run_id IN ({placeholders})",
            run_ids,
        ).fetchone()
        calls, prompt, completion, duration = row
        models = {default_model: int(calls)} if calls else {}
        return {
            "promptTokens": int(prompt),
            "completionTokens": int(completion),
            "tokens": int(prompt + completion),
            "calls": int(calls),
            "durationMs": int(duration),
            "models": models,
            "strongCalls": 0,
        }
    finally:
        db.close()


def current_version_html(detail: dict) -> str:
    versions = detail.get("versions") or []
    current_id = (detail.get("project") or {}).get("current_version_id")
    current = next((v for v in versions if v.get("id") == current_id), None) or (versions[-1] if versions else None)
    return (current or {}).get("html", "")


def summarize_failed_checks(run: dict) -> list[dict]:
    report = run.get("verification") or {}
    result = []
    for check in report.get("checks") or []:
        if check.get("status") == "failed":
            result.append(
                {
                    "id": check.get("id"),
                    "title": check.get("title"),
                    "status": check.get("status"),
                    "code": check.get("code"),
                    "detail": (check.get("detail") or "")[:300],
                }
            )
    return result


def run_one_case(browser, case: dict, db_path: str, timeout_s: float, default_model: str, run_index: int) -> dict:
    record = {
        "caseId": case["id"],
        "category": case["category"],
        "title": case["title"],
        "run": run_index + 1,
        "fixed": False,
        "candidateFixed": False,
        "passRound": None,
        "roundsAttempted": 0,
        "savedVersion": False,
        "totalDurationMs": 0,
        "promptTokens": 0,
        "completionTokens": 0,
        "tokens": 0,
        "calls": 0,
        "models": {},
        "strongCalls": 0,
        "rounds": [],
        "error": None,
    }
    ctx = browser.new_context(viewport={"width": 1440, "height": 900})
    page = ctx.new_page()
    try:
        pid = seed_project(page, case, db_path)
        open_project(page, pid)
        prompts = [case["userPrompt"], case.get("followUpPrompt") or case["userPrompt"]]
        for round_no in (1, 2):
            record["roundsAttempted"] = round_no
            if round_no > 1:
                # 重新打开项目，确保上一轮失败后 UI 回到空闲状态（等价用户刷新后继续反馈）
                open_project(page, pid)
            before = detail_of(page, pid)
            before_run_ids = {r["id"] for r in before.get("runs", [])}
            before_version_ids = {v["id"] for v in before.get("versions", [])}
            t0 = time.time()
            send_feedback(page, prompts[round_no - 1])
            try:
                after, new_runs = wait_for_round(page, pid, before_run_ids, timeout_s)
            except Exception as error:  # noqa: BLE001
                elapsed_ms = int((time.time() - t0) * 1000)
                # 超时后尝试取消，避免任务继续占用真实模型额度
                try:
                    now = detail_of(page, pid)
                    running = [r for r in now.get("runs", []) if r["id"] not in before_run_ids and r["status"] == "running"]
                    if running:
                        page.evaluate(
                            "async (rid) => { await fetch(`/api/runs/${rid}/cancel`, { method: 'POST' }).catch(() => {}); }",
                            running[-1]["id"],
                        )
                except Exception:
                    pass
                record["totalDurationMs"] += elapsed_ms
                record["error"] = str(error)
                record["rounds"].append(
                    {
                        "round": round_no,
                        "prompt": prompts[round_no - 1],
                        "durationMs": elapsed_ms,
                        "error": str(error),
                    }
                )
                break

            elapsed_ms = int((time.time() - t0) * 1000)
            last_run = new_runs[-1]
            new_run_ids = [r["id"] for r in new_runs]
            usage = usage_for_runs(db_path, new_run_ids, default_model)
            record["totalDurationMs"] += elapsed_ms
            record["promptTokens"] += usage["promptTokens"]
            record["completionTokens"] += usage["completionTokens"]
            record["tokens"] += usage["tokens"]
            record["calls"] += usage["calls"]
            record["strongCalls"] += usage["strongCalls"]
            for model, n in usage["models"].items():
                record["models"][model] = record["models"].get(model, 0) + n

            candidate = latest_candidate(page, last_run["id"])
            if candidate and isinstance(candidate.get("html"), str):
                candidate_html = candidate["html"]
                evaluated_kind = "candidate"
            else:
                candidate_html = current_version_html(after)
                evaluated_kind = "current_version"

            candidate_oracle = evaluate_oracle(browser, candidate_html, case["oracle"])
            new_versions = [v for v in after.get("versions", []) if v["id"] not in before_version_ids]
            saved_new = len(new_versions) > 0
            if saved_new:
                record["savedVersion"] = True

            # 用户真正能看到的是当前已保存版本：单独判定；候选内容修好但没保存不算交付
            saved_html = current_version_html(after)
            if saved_html and saved_html == candidate_html:
                delivered_oracle = candidate_oracle
            elif saved_html:
                delivered_oracle = evaluate_oracle(browser, saved_html, case["oracle"])
            else:
                delivered_oracle = {"ok": False, "reason": "没有可检查的当前版本"}

            round_record = {
                "round": round_no,
                "prompt": prompts[round_no - 1],
                "durationMs": elapsed_ms,
                "runId": last_run["id"],
                "runStatus": last_run.get("status"),
                "runError": last_run.get("error"),
                "savedNewVersion": saved_new,
                "newVersionSeq": [v.get("seq") for v in new_versions],
                "evaluated": evaluated_kind,
                "candidateFound": bool(candidate),
                "candidateFixed": bool(candidate_oracle.get("ok")),
                "candidateOracleReason": candidate_oracle.get("reason", ""),
                "deliveredFixed": bool(delivered_oracle.get("ok")),
                "deliveredOracleReason": delivered_oracle.get("reason", ""),
                "failedChecks": summarize_failed_checks(last_run),
                "usage": usage,
            }
            record["rounds"].append(round_record)
            if candidate_oracle.get("ok"):
                record["candidateFixed"] = True
            if delivered_oracle.get("ok"):
                record["fixed"] = True
                record["passRound"] = round_no
                break
        return record
    except Exception as error:  # noqa: BLE001
        record["error"] = f"{type(error).__name__}: {error}"
        return record
    finally:
        ctx.close()


def aggregate(results: list[dict], cases: list[dict], runs_per_case: int) -> dict:
    total = len(results)
    fixed = [r for r in results if r["fixed"]]
    candidate_fixed = [r for r in results if r.get("candidateFixed")]
    saved = [r for r in results if r["savedVersion"]]
    fixed_1 = [r for r in fixed if r["passRound"] == 1]
    fixed_2 = [r for r in fixed if r["passRound"] == 2]
    fixed_no_save = [r for r in results if r.get("candidateFixed") and not r["fixed"]]
    per_case = {}
    for case in cases:
        rows = [r for r in results if r["caseId"] == case["id"]]
        per_case[case["id"]] = {
            "category": case["category"],
            "title": case["title"],
            "runs": len(rows),
            "fixed": sum(1 for r in rows if r["fixed"]),
            "candidateFixed": sum(1 for r in rows if r.get("candidateFixed")),
            "saved": sum(1 for r in rows if r["savedVersion"]),
            "fixedRound1": sum(1 for r in rows if r["fixed"] and r["passRound"] == 1),
            "fixedRound2": sum(1 for r in rows if r["fixed"] and r["passRound"] == 2),
            "errors": sum(1 for r in rows if r.get("error")),
            "avgDurationMs": round(sum(r["totalDurationMs"] for r in rows) / len(rows)) if rows else 0,
            "avgTokens": round(sum(r["tokens"] for r in rows) / len(rows)) if rows else 0,
        }
    return {
        "cases": len(cases),
        "totalRuns": total,
        "fixedRuns": len(fixed),
        "fixedRate": round(len(fixed) / total, 4) if total else 0,
        "candidateFixedRuns": len(candidate_fixed),
        "candidateFixedRate": round(len(candidate_fixed) / total, 4) if total else 0,
        "savedRuns": len(saved),
        "savedRate": round(len(saved) / total, 4) if total else 0,
        "fixedWithoutSaveRuns": len(fixed_no_save),
        "fixedWithin1Run": len(fixed_1),
        "fixedWithin2Runs": len(fixed_2),
        "fixedRateWithin1": round(len(fixed_1) / total, 4) if total else 0,
        "fixedRateWithin2": round((len(fixed_1) + len(fixed_2)) / total, 4) if total else 0,
        "avgFixRound": round(sum(r["passRound"] for r in fixed) / len(fixed), 2) if fixed else None,
        "avgDurationMsPerRun": round(sum(r["totalDurationMs"] for r in results) / total) if total else 0,
        "avgTokensPerRun": round(sum(r["tokens"] for r in results) / total) if total else 0,
        "totalPromptTokens": sum(r["promptTokens"] for r in results),
        "totalCompletionTokens": sum(r["completionTokens"] for r in results),
        "totalTokens": sum(r["tokens"] for r in results),
        "totalCalls": sum(r["calls"] for r in results),
        "totalStrongCalls": sum(r["strongCalls"] for r in results),
        "errorRuns": sum(1 for r in results if r.get("error")),
        "perCase": per_case,
    }


def write_markdown(report: dict, out_path: Path) -> None:
    s = report["summary"]
    lines = [
        f"# 修复收敛评测 — {report['label']}",
        "",
        f"- 生成时间：{report['generatedAt']}",
        f"- 分支/提交：{report['git'].get('branch') or '-'} @ {report['git'].get('commit') or '-'}",
        f"- 默认模型：`{report.get('model')}`；增强模型：`{report.get('escalationModel') or '未配置'}`",
        f"- 规模：{s['cases']} 个案例 × 每案 {report['runsPerCase']} 次 = {s['totalRuns']} 次真实模型运行；最多 2 轮用户反馈",
        f"- **用户可见问题消失（两轮内，当前已保存版本通过条件）**：{s['fixedRuns']}/{s['totalRuns']}（{s['fixedRate'] * 100:.1f}%）；第 1 轮修好 {s['fixedWithin1Run']} 次，第 2 轮修好 {s['fixedWithin2Runs']} 次",
        f"- **候选内容已修好（最新候选通过条件）**：{s['candidateFixedRuns']}/{s['totalRuns']}（{s['candidateFixedRate'] * 100:.1f}%）；候选修好但未交付为当前版本 {s['fixedWithoutSaveRuns']} 次",
        f"- **保存为新版本**：{s['savedRuns']}/{s['totalRuns']}（{s['savedRate'] * 100:.1f}%）",
        f"- 平均轮数（已修好案例）：{s['avgFixRound'] if s['avgFixRound'] is not None else '-'}；平均耗时/次：{s['avgDurationMsPerRun'] / 1000:.1f}s；平均 token/次：{s['avgTokensPerRun']}",
        f"- 总 token：{s['totalTokens']}（输入 {s['totalPromptTokens']} / 输出 {s['totalCompletionTokens']}）；模型调用 {s['totalCalls']} 次；增强模型调用 {s['totalStrongCalls']} 次",
        "",
        "## 判定口径",
        "",
        "- 一轮 = 用户发送一次反馈，系统内部允许自动补丁/修复候选，直到任务结束；两轮内修好 = 第 1 或第 2 轮后问题消失。",
        "- “用户可见问题消失”由独立浏览器通过条件（oracles.py）检查**该轮结束时用户当前能看到的已保存版本**；不采用产品验收报告自评。",
        "- 同时单独判定**最新候选**是否满足条件，以及是否保存了新版本：候选修好但没保存/保存了但没修好都分开统计。",
        "- 判定在干净浏览器上下文中执行，提供隔离的 window.appStorage（localStorage 支撑 reload 持久化检查）。",
        "",
        "## 分案例结果",
        "",
        "| 案例 | 类别 | 用户修好/次数 | 候选修好/次数 | 保存/次数 | 第1轮/第2轮修好 | 平均耗时 | 平均token |",
        "| --- | --- | --- | --- | --- | --- | --- | --- |",
    ]
    for cid, row in s["perCase"].items():
        lines.append(
            f"| {cid}（{row['title']}） | {row['category']} | {row['fixed']}/{row['runs']} | {row['candidateFixed']}/{row['runs']} | {row['saved']}/{row['runs']} | "
            f"{row['fixedRound1']}/{row['fixedRound2']} | {row['avgDurationMs'] / 1000:.1f}s | {row['avgTokens']} |"
        )
    lines += ["", "## 未修好/异常运行明细", ""]
    failed = [r for r in report["results"] if not r["fixed"] or r.get("error")]
    if not failed:
        lines.append("- 无")
    else:
        for r in failed:
            reasons = []
            if r.get("error"):
                reasons.append(f"运行异常：{r['error'][:220]}")
            for rd in reversed(r.get("rounds", [])):
                if rd.get("error"):
                    reasons.append(f"第{rd['round']}轮错误：{rd['error'][:220]}")
                elif rd.get("deliveredOracleReason"):
                    note = f"第{rd['round']}轮当前版本：{rd['deliveredOracleReason'][:200]}"
                    if rd.get("candidateFixed"):
                        note += "（候选内容已满足条件，但未成为已保存版本）"
                    reasons.append(note)
                elif rd.get("runError"):
                    reasons.append(f"第{rd['round']}轮任务失败：{str(rd['runError'])[:180]}")
            lines.append(f"- **{r['caseId']} #{r['run']}**（轮数 {r['roundsAttempted']}，token {r['tokens']}）：{'；'.join(reasons) or '未达到通过条件'}")
    lines += ["", "## 说明", ""]
    lines.append("- 失败归因可结合每轮保存的 `runError` 与 `failedChecks` 查看原始 JSON 报告；本报告不包含密钥、服务器地址或个人信息。")
    out_path.parent.mkdir(parents=True, exist_ok=True)
    out_path.write_text("\n".join(lines) + "\n", encoding="utf-8")


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--cases-dir", default=os.environ.get("EVAL_CASES_DIR", str(DEFAULT_CASES_DIR)))
    parser.add_argument("--case", action="append", default=[])
    parser.add_argument("--cases", default="")
    parser.add_argument("--runs", type=int, default=int(os.environ.get("EVAL_RUNS", "3")))
    parser.add_argument("--timeout", type=float, default=float(os.environ.get("EVAL_TIMEOUT_SEC", "300")))
    parser.add_argument("--out-json", default=os.environ.get("EVAL_OUT_JSON", str(ROOT / "docs" / "eval" / "baseline.json")))
    parser.add_argument("--out-md", default=os.environ.get("EVAL_OUT_MD", str(ROOT / "docs" / "eval" / "baseline.md")))
    parser.add_argument("--label", default=os.environ.get("EVAL_LABEL", "阶段一基线（当前 dev）"))
    parser.add_argument("--validate-only", action="store_true")
    args = parser.parse_args()

    only = list(args.case)
    if args.cases:
        only.extend([x.strip() for x in args.cases.split(",") if x.strip()])
    cases = load_cases(Path(args.cases_dir), only or None)

    with sync_playwright() as p:
        browser = p.chromium.launch()
        if args.validate_only:
            failed = 0
            for case in cases:
                result = evaluate_oracle(browser, case["_html"], case["oracle"])
                status = "OK(起始不满足)" if not result["ok"] else "INVALID(起始已满足)"
                if result["ok"]:
                    failed += 1
                print(f"[{case['id']}] {status} — {result['reason'] or '通过'}", flush=True)
            browser.close()
            return 1 if failed else 0

        base_url = os.environ.get("EVAL_BASE_URL") or os.environ.get("BASE_URL")
        db_path = os.environ.get("EVAL_DB_PATH") or os.environ.get("DB_PATH")
        if not base_url or not db_path:
            raise SystemExit("需要 BASE_URL 和 DB_PATH（通常由 scripts/eval/run.mjs 启动）")
        os.environ["BASE_URL"] = base_url
        if not Path(db_path).exists():
            raise SystemExit(f"数据库不存在: {db_path}")
        default_model = os.environ.get("EVAL_MODEL_NAME") or os.environ.get("LLM_MODEL") or "unknown"
        escalation_model = resolved_escalation_model(default_model)
        results: list[dict] = []
        started = time.time()
        for case in cases:
            for run_index in range(args.runs):
                print(f"[eval] {case['id']} run {run_index + 1}/{args.runs} ...", flush=True)
                rec = run_one_case(browser, case, db_path, args.timeout, default_model, run_index)
                results.append(rec)
                print(
                    f"[eval] {case['id']} run {run_index + 1}: fixed={rec['fixed']} round={rec['passRound']} "
                    f"saved={rec['savedVersion']} rounds={rec['roundsAttempted']} duration={rec['totalDurationMs'] / 1000:.1f}s "
                    f"tokens={rec['tokens']} calls={rec['calls']} error={rec.get('error') or '-'}",
                    flush=True,
                )
                # 每完成一次就写中间报告，长跑中断也能保留结果
                partial = {
                    "label": args.label,
                    "generatedAt": datetime.now(timezone.utc).isoformat(),
                    "mode": "real_model",
                    "model": default_model,
                    "escalationModel": escalation_model,
                    "runsPerCase": args.runs,
                    "maxRounds": 2,
                    "git": git_info(),
                    "elapsedSec": round(time.time() - started, 1),
                    "notes": {
                        "round": "一轮 = 一次用户反馈触发的完整任务（含内部自动修复候选）",
                        "fixed": "用户可见问题消失：独立浏览器 oracle 检查该轮结束时的当前已保存版本；不是产品验收自评",
                        "candidateFixed": "最新候选内容满足独立 oracle；与是否保存/交付分开记录",
                        "saved": "是否在该轮保存了新版本；保存成功不等于问题修好",
                    },
                    "summary": aggregate(results, cases, args.runs),
                    "results": results,
                }
                out_json = Path(args.out_json)
                out_json.parent.mkdir(parents=True, exist_ok=True)
                out_json.write_text(json.dumps(partial, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
                write_markdown(partial, Path(args.out_md))
        browser.close()

        report = {
            "label": args.label,
            "generatedAt": datetime.now(timezone.utc).isoformat(),
            "mode": "real_model",
            "model": default_model,
            "escalationModel": escalation_model,
            "runsPerCase": args.runs,
            "maxRounds": 2,
            "git": git_info(),
            "elapsedSec": round(time.time() - started, 1),
            "notes": {
                "round": "一轮 = 一次用户反馈触发的完整任务（含内部自动修复候选）",
                "fixed": "用户可见问题消失：独立浏览器 oracle 检查该轮结束时的当前已保存版本；不是产品验收自评",
                "candidateFixed": "最新候选内容满足独立 oracle；与是否保存/交付分开记录",
                "saved": "是否在该轮保存了新版本；保存成功不等于问题修好",
            },
            "summary": aggregate(results, cases, args.runs),
            "results": results,
        }
        Path(args.out_json).parent.mkdir(parents=True, exist_ok=True)
        Path(args.out_json).write_text(json.dumps(report, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
        write_markdown(report, Path(args.out_md))
        s = report["summary"]
        print(
            f"\n[done] fixed {s['fixedRuns']}/{s['totalRuns']} ({s['fixedRate'] * 100:.1f}%), "
            f"saved {s['savedRuns']}/{s['totalRuns']}, tokens {s['totalTokens']}, elapsed {report['elapsedSec']}s",
            flush=True,
        )
    return 0


if __name__ == "__main__":
    sys.exit(main())
