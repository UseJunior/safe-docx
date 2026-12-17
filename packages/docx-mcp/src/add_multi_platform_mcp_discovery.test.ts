import { describe, expect, test } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';


const REPO_ROOT = path.resolve(import.meta.dirname, '..', '..', '..');

describe('Multi-platform MCP discovery docs', () => {

  test(
    'Scenario: Gemini CLI discovers SafeDocX via extension manifest',
    async () => {
      const manifestPath = path.join(REPO_ROOT, 'gemini-extension.json');
      expect(fs.existsSync(manifestPath)).toBe(true);

      const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf-8'));
      expect(manifest.mcpServers).toBeDefined();
      expect(manifest.mcpServers['safe-docx']).toBeDefined();
      expect(manifest.mcpServers['safe-docx'].command).toBe('npx');
      expect(manifest.mcpServers['safe-docx'].args).toContain('@usejunior/safe-docx');
    },
  );

  test(
    'Scenario: Extension manifest is valid JSON with required fields',
    async () => {
      const manifestPath = path.join(REPO_ROOT, 'gemini-extension.json');
      const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf-8'));

      expect(manifest.name).toBe('safe-docx');
      expect(manifest.version).toBeDefined();
      expect(manifest.description).toBeDefined();
      expect(manifest.mcpServers).toBeDefined();
      expect(manifest.entrypoint).toBe('GEMINI.md');
      expect(manifest.contextFileName).toBe('GEMINI.md');

      const entrypointPath = path.join(REPO_ROOT, manifest.entrypoint);
      expect(fs.existsSync(entrypointPath)).toBe(true);

      const entrypointContent = fs.readFileSync(entrypointPath, 'utf-8');
      expect(entrypointContent).toContain('read_file');
      expect(entrypointContent).toContain('replace_text');

      const server = manifest.mcpServers['safe-docx'];
      expect(server.command).toBeDefined();
      expect(server.args).toBeDefined();
    },
  );

  test(
    'Scenario: AI agent configures SafeDocX from install guide',
    async () => {
      const installGuidePath = path.join(REPO_ROOT, 'packages', 'docx-mcp', 'llms-install.md');
      expect(fs.existsSync(installGuidePath)).toBe(true);

      const content = fs.readFileSync(installGuidePath, 'utf-8');
      expect(content).toContain('docs/installation.md');
      expect(content).toContain('/absolute/path/to/safe-docx');
      expect(content).toContain('command -v safe-docx');
      expect(content).toContain('@usejunior/safe-docx');
      expect(content).toContain('Claude Desktop');
      expect(content).toContain('Claude Code');
      expect(content).toContain('Gemini CLI');
      expect(content).toContain('Cline');
      expect(content).toContain('Generic MCP Client');
    },
  );

  test(
    'Scenario: Gemini model reads context file for tool guidance',
    async () => {
      const geminiMdPath = path.join(REPO_ROOT, 'GEMINI.md');
      expect(fs.existsSync(geminiMdPath)).toBe(true);

      const content = fs.readFileSync(geminiMdPath, 'utf-8');
      expect(content).toContain('read_file');
      expect(content).toContain('replace_text');
      expect(content).toContain('save');
      expect(content).toContain('local');
      expect(content).toContain('Trust Boundary');
    },
  );
});
