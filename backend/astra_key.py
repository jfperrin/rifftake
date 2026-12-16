"""Configure the optional Astra integration from a private terminal on the host."""

import argparse
import getpass
import os
import stat
import sys
import tempfile
from pathlib import Path


def key_path() -> Path:
    config = Path.home() / ".config"
    current = config / "rifftake" / "openai.key"
    previous = config / "riffline" / "openai.key"
    if not current.exists() and previous.exists():
        return previous
    return current


def api_key() -> str:
    # Reread on demand so the operator can rotate the key without dropping jobs.
    if value := os.environ.get("OPENAI_API_KEY", "").strip():
        return value
    path = key_path()
    try:
        info = path.lstat()
        if not stat.S_ISREG(info.st_mode) or info.st_uid != os.getuid() or info.st_mode & 0o077:
            return ""
        return path.read_text(encoding="ascii").strip()
    except (OSError, UnicodeError):
        return ""


def save_key(value: str):
    if not value.startswith("sk-") or len(value) < 20 or not value.isascii() or not all(33 <= ord(c) <= 126 for c in value):
        raise ValueError("Format de clé incorrect. Copiez uniquement la clé secrète OpenAI.")
    path = key_path()
    path.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
    with tempfile.NamedTemporaryFile(mode="w", dir=path.parent, delete=False) as temp:
        temp.write(value + "\n")
    try:
        os.replace(temp.name, path)
    finally:
        Path(temp.name).unlink(missing_ok=True)


def main():
    parser = argparse.ArgumentParser(description="Gérer la clé OpenAI de RiffTake sur ce poste.")
    group = parser.add_mutually_exclusive_group()
    group.add_argument("--remove", action="store_true", help="Supprimer la clé enregistrée dans le fichier local")
    group.add_argument("--status", action="store_true", help="Vérifier la présence d’une clé sans contacter OpenAI")
    args = parser.parse_args()
    if args.status:
        print("Clé détectée (accès non testé)." if api_key() else "Aucune clé configurée.")
        return
    if args.remove:
        key_path().unlink(missing_ok=True)
        print("Fichier local supprimé. Pour révoquer la clé, utilisez le tableau de bord OpenAI.")
    else:
        if not sys.stdin.isatty():
            sys.exit("Utilisez un terminal interactif sur le poste qui héberge RiffTake.")
        try:
            save_key(getpass.getpass("Collez votre clé API OpenAI (saisie invisible), puis appuyez sur Entrée : ").strip())
        except (KeyboardInterrupt, EOFError):
            sys.exit("Annulé.")
        except ValueError as exc:
            sys.exit(str(exc))
        print("Clé enregistrée. Ouvrez http://127.0.0.1:5173 sur ce poste et préparez une mesure avec Astra.")
    if os.getenv("OPENAI_API_KEY", "").strip():
        print("Attention, la variable OPENAI_API_KEY reste prioritaire si le serveur la reçoit.")


if __name__ == "__main__":
    main()
