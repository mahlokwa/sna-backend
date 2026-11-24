-- SYNTHETIC TEST BASELINE ONLY. Reconstructed from app queries, NOT exported from production.
-- Do not apply this baseline to an existing database. Actual production schema remains unverified.
CREATE TABLE staff (
 staffId INT PRIMARY KEY AUTO_INCREMENT, fullName VARCHAR(255) NOT NULL,
 role ENUM('instructor','employer') NOT NULL, email VARCHAR(254) UNIQUE NOT NULL,
 phoneNumber VARCHAR(30), username VARCHAR(100) UNIQUE NOT NULL, passwordHash VARCHAR(255) NOT NULL,
 is_active BOOLEAN NOT NULL DEFAULT TRUE, createdAt TIMESTAMP DEFAULT CURRENT_TIMESTAMP
) ENGINE=InnoDB;
CREATE TABLE customers (
 customerId INT PRIMARY KEY AUTO_INCREMENT, fullName VARCHAR(255) NOT NULL,
 phoneNumber VARCHAR(30), email VARCHAR(254), address TEXT, package_type VARCHAR(40),
 packagePrice DECIMAL(10,2) NOT NULL, drivingLessonsPrice DECIMAL(10,2) NOT NULL,
 learnersFee DECIMAL(10,2) NOT NULL, totalLessons INT NOT NULL, pricePerLesson DECIMAL(10,2) NOT NULL,
 lessonsUsed INT NOT NULL DEFAULT 0, emergency_contact_name VARCHAR(255), emergency_contact_phone VARCHAR(30),
 booking_token VARCHAR(13) UNIQUE NOT NULL, archived BOOLEAN NOT NULL DEFAULT FALSE
) ENGINE=InnoDB;
CREATE TABLE trucks (
 id INT PRIMARY KEY AUTO_INCREMENT, number_plate VARCHAR(30) NOT NULL,
 instructor_id INT, is_active BOOLEAN NOT NULL DEFAULT TRUE,
 FOREIGN KEY (instructor_id) REFERENCES staff(staffId)
) ENGINE=InnoDB;
CREATE TABLE bookings (
 bookingId INT PRIMARY KEY AUTO_INCREMENT, customerId INT NOT NULL, lessonDate DATE NOT NULL,
 startTime TIME NOT NULL, endTime TIME NOT NULL,
 status ENUM('booked','confirmed','cancelled','completed') NOT NULL DEFAULT 'booked',
 truck_id INT, instructorId INT, createdAt TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
 FOREIGN KEY(customerId) REFERENCES customers(customerId), FOREIGN KEY(truck_id) REFERENCES trucks(id),
 FOREIGN KEY(instructorId) REFERENCES staff(staffId),
 INDEX slot_lookup(lessonDate,truck_id,startTime), INDEX learner_lookup(customerId,lessonDate)
) ENGINE=InnoDB;
CREATE TABLE payments (
 paymentId INT PRIMARY KEY AUTO_INCREMENT, customerId INT NOT NULL, packageDescription VARCHAR(255),
 amountPaid DECIMAL(10,2) NOT NULL, amountTowardLessons DECIMAL(10,2) NOT NULL DEFAULT 0,
 amountTowardLearners DECIMAL(10,2) NOT NULL DEFAULT 0, amountOwing DECIMAL(10,2) DEFAULT 0,
 notes TEXT, recordedBy VARCHAR(255), paymentDate DATETIME DEFAULT CURRENT_TIMESTAMP,
 FOREIGN KEY(customerId) REFERENCES customers(customerId)
) ENGINE=InnoDB;
