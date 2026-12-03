import sqlite3
conn = sqlite3.connect('C:\\Users\\julianotimoteo\\AppData\\Local\\MapFy Intelligence Hub\\database\\hub.sqlite3')
c = conn.cursor()
c.execute('SELECT key, value FROM system_health')
print('system_health:', c.fetchall())
c.execute('SELECT type, status, dequeue_time FROM jobs ORDER BY id DESC LIMIT 20')
print('jobs:', c.fetchall())
conn.close()